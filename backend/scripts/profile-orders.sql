-- Executed with the CRM application role. Shared projections expose no financial columns.
DO $install$
BEGIN
 IF current_schema() <> 'crm' OR to_regclass('sprofile.crm_service_directory') IS NULL THEN RETURN; END IF;
 -- Only publish fixed service labels and verified quantities. Never project free text or images.
 CREATE OR REPLACE FUNCTION crm.profile_note_hints(body text, kind text, units integer)
 RETURNS text[] LANGUAGE plpgsql IMMUTABLE SET search_path=pg_catalog AS $hints$
 DECLARE line text; m text[]; hints text[] := '{}'; gift text;
 BEGIN
   IF body IS NULL OR body='' THEN RETURN hints; END IF;
   FOREACH line IN ARRAY regexp_split_to_array(regexp_replace(normalize(body,NFKC),'[[:blank:]]','','g'),'[。;！？!?\n\r]+') LOOP
     IF line='' THEN CONTINUE; END IF;
     IF kind='授课' AND line ~ '(赠送?|加送|补送|送)[了共计额外再一二三四五六七八九十百两0-9.+]*(课时|节课|小时)|赠课|课时赠送|赠送.{0,6}(取消|作废)|取消赠送|赠送部分' THEN
       m := regexp_match(line,'^签约([0-9]{1,4})课时,?赠送([0-9]{1,4})课时,?(?:合计|共)(?:可授)?([0-9]{1,4})课时$');
       IF m IS NOT NULL AND m[1]::int>0 AND m[2]::int>0 AND m[1]::int+m[2]::int=m[3]::int
           AND units IN (m[1]::int,m[3]::int) AND body !~ '取消|作废|撤回|更正|待定|尚未|不赠|未赠|[?？]' THEN
         gift := format('签约 %s 课时，赠送 %s 课时，合计可授 %s 课时',m[1]::int,m[2]::int,m[3]::int);
       ELSE gift := '请核对赠课安排'; END IF;
       hints := array_append(hints,gift);
     END IF;
     IF kind='授课' AND line ~ '排课|调课|补课|上课时间|开课时间|更换老师|指定老师|授课老师' THEN
       hints := array_append(hints,'请核对授课安排');
     END IF;
     IF kind='授课' AND line ~ '(共用|共享|分配|平分).{0,6}课时|课时.{0,5}(共用|共享|分配|平分)|实际(上课|授课|听课|就读)的?(人|学生|学员)|代签|分别上课' THEN
       hints := array_append(hints,'请核对实际学员及课时分配');
     END IF;
     IF kind='申请' AND line ~ '出愿|加申|申请院校|申请学校|申请专业|申请方向|志愿校|入学时间|入学目标|申请材料|文书|套磁' THEN
       hints := array_append(hints,'请核对申请要求及时间安排');
     END IF;
     IF line ~ '暂停服务|恢复服务|终止服务|服务延期|延长服务|延期入学|停课|复课|转课|退课|休学' THEN
       hints := array_append(hints,'请核对服务期限或状态');
     END IF;
   END LOOP;
   RETURN hints;
 END $hints$;
 CREATE OR REPLACE VIEW crm.profile_sync_orders AS
 SELECT o."orderNo" AS order_no, coalesce(nullif(o."signedCustomerName",''),nullif(c."realName",''),c.name) AS student_name,
 p.name AS product, coalesce(p.category,'') AS category,
 -- Service attribution follows the current customer. Settled commissions keep their own snapshot.
 coalesce(CASE WHEN c."sourceCategory"='SELF' THEN a.name ELSE ch.name END,'') AS channel,
 to_char((o."signedAt" AT TIME ZONE 'UTC') AT TIME ZONE 'Asia/Tokyo','YYYY-MM-DD') AS signed_day,
 ARRAY(SELECT l."serviceId" FROM crm."OrderProfileService" l WHERE l."orderId"=o.id ORDER BY l."serviceId") AS service_ids,
 CASE WHEN p.category='授课' THEN o.quantity END AS teaching_units, o.id AS order_id, o.status::text AS order_status,
 CASE WHEN c."sourceCategory" <> 'SELF' AND ch."deletedAt" IS NULL AND ch."cooperationStatus"='ACTIVE'
      THEN ch."channelNo" END AS channel_no,
 -- A missing channel number alone cannot distinguish self acquisition from a retired partner.
 CASE WHEN c."sourceCategory"='SELF' AND a.active AND a."deletedAt" IS NULL
      THEN a.id::text END AS acquisition_id,
 CASE WHEN o."refundAmount">0 OR o.status::text='REFUNDED' THEN '订单有退款'
      WHEN o.status::text='CANCELLED' THEN '订单已取消'
      WHEN c."sourceCategory"='SELF' THEN
        CASE WHEN a.id IS NULL OR trim(a.name)='' THEN '自获取渠道缺失'
             WHEN NOT a.active OR a."deletedAt" IS NOT NULL THEN '自获取渠道已停用或删除' END
      WHEN ch.id IS NULL OR trim(ch.name)='' OR trim(ch."channelNo")='' THEN '签约渠道缺失'
      WHEN ch."deletedAt" IS NOT NULL OR ch."cooperationStatus"<>'ACTIVE' THEN '签约渠道已停用或删除'
 END AS channel_issue,
 CASE WHEN o.status::text NOT IN ('REFUNDED','CANCELLED') AND p.category IN ('授课','申请') THEN
   ARRAY(
     WITH notes AS (
       SELECT o.remark AS body UNION ALL SELECT n.body FROM crm."OrderNote" n WHERE n."orderId"=o.id
     ), hints AS (
       SELECT DISTINCT hint FROM notes
       CROSS JOIN LATERAL unnest(crm.profile_note_hints(notes.body,p.category,o.quantity)) hint
     )
     -- Ambiguous or conflicting gift notes must not present a specific quota as confirmed.
     SELECT DISTINCT CASE WHEN hint LIKE '签约 %' AND
       (SELECT count(*) FROM hints WHERE hint LIKE '签约 %' OR hint='请核对赠课安排')>1
       THEN '请核对赠课安排' ELSE hint END
     FROM hints ORDER BY 1
   )
 ELSE ARRAY[]::text[] END AS service_hints
 FROM crm."Order" o JOIN crm."Customer" c ON c.id=o."customerId" AND c."deletedAt" IS NULL
 JOIN crm."Product" p ON p.id=o."productId" LEFT JOIN crm."Channel" ch ON ch.id=c."channelId"
 LEFT JOIN crm."AcquisitionChannel" a ON a.id=c."acquisitionChannelId"
 WHERE o."profileSyncEnabled" AND o."deletedAt" IS NULL;

 CREATE OR REPLACE FUNCTION crm.profile_account_active(p_id integer) RETURNS boolean
 LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $account$
 SELECT EXISTS (SELECT 1 FROM crm."User" WHERE id=p_id AND status='active' AND "deletedAt" IS NULL)
 $account$;
 REVOKE ALL ON FUNCTION crm.profile_account_active(integer) FROM PUBLIC;

 CREATE OR REPLACE FUNCTION crm.profile_name(value text) RETURNS text
 LANGUAGE sql IMMUTABLE STRICT SET search_path=pg_catalog AS $name$
 SELECT lower(regexp_replace(regexp_replace(translate(value,'（）','()'),'\([^()]*\)\s*$',''),'[[:space:]　]+','','g'))
 $name$;

 CREATE OR REPLACE FUNCTION crm.attach_profile_service(p_no text,p_service text,p_new boolean,p_actor text)
 RETURNS integer LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $link$
 DECLARE oid integer; category text; kind text; added integer; signer text; student text; units integer;
 BEGIN
   SELECT o.id,p.category,crm.profile_name(coalesce(nullif(o."signedCustomerName",''),nullif(c."realName",''),c.name)),o.quantity
     INTO oid,category,signer,units FROM crm."Order" o JOIN crm."Customer" c ON c.id=o."customerId"
   JOIN crm."Product" p ON p.id=o."productId" WHERE o."orderNo"=p_no AND o."deletedAt" IS NULL
     AND c."deletedAt" IS NULL AND o."profileSyncEnabled" AND o.status::text NOT IN ('REFUNDED','CANCELLED') FOR UPDATE OF o;
   IF oid IS NULL THEN RAISE EXCEPTION 'PROFILE_LINK: 订单不存在、已退款、已取消或已关闭同步'; END IF;
   SELECT service_type,crm.profile_name(student_name) INTO kind,student FROM sprofile.crm_service_directory WHERE service_id=p_service;
   IF student IS NULL OR student = '' OR student IS DISTINCT FROM signer THEN RAISE EXCEPTION 'PROFILE_LINK: 服务学生与签约姓名不符'; END IF;
   IF kind IS NULL OR (category='授课' AND kind<>'teaching') OR (category='申请' AND kind<>'application')
     THEN RAISE EXCEPTION 'PROFILE_LINK: 服务类型与签约订单不符'; END IF;
   IF p_new AND EXISTS(SELECT 1 FROM crm."OrderProfileService" WHERE "orderId"=oid)
     THEN RAISE EXCEPTION 'PROFILE_LINK: 订单已有服务，请刷新后核对'; END IF;
   IF p_new AND category='授课' AND units IS NOT NULL AND NOT EXISTS (
     SELECT 1 FROM sprofile.crm_service_feedback WHERE service_id=p_service
       AND (feedback #>> '{teachingTime,totalMinutes}')::numeric = units::numeric * 60
   ) THEN RAISE EXCEPTION 'PROFILE_LINK: 签约课时已变化，请刷新订单后重新建档'; END IF;
   INSERT INTO crm."OrderProfileService" ("orderId","serviceId") VALUES (oid,p_service) ON CONFLICT DO NOTHING;
   GET DIAGNOSTICS added = ROW_COUNT;
   IF added=1 THEN
     -- Both applications use this entry point. A channel conflict rolls back the link as well.
     IF to_regprocedure('sprofile.apply_order_channel(text,text,text)') IS NOT NULL THEN
       PERFORM sprofile.apply_order_channel(p_no,p_service,p_actor);
     END IF;
     INSERT INTO crm."AuditLog" ("relatedType","relatedId",action,"newValue",reason)
       VALUES ('Order',oid,'LINK_PROFILE_SERVICE',p_service,p_actor);
   END IF;
   RETURN added;
 END $link$;
 REVOKE ALL ON FUNCTION crm.attach_profile_service(text,text,boolean,text) FROM PUBLIC;
 IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname='tyai_sprofile') THEN
   GRANT USAGE ON SCHEMA crm TO tyai_sprofile;
   GRANT SELECT ON crm.profile_sync_orders TO tyai_sprofile;
   GRANT EXECUTE ON FUNCTION crm.profile_account_active(integer) TO tyai_sprofile;
   GRANT EXECUTE ON FUNCTION crm.attach_profile_service(text,text,boolean,text) TO tyai_sprofile;
 END IF;
END $install$;
