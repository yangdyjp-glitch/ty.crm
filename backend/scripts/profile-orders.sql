-- Executed with the CRM application role. Shared projections expose no financial columns.
DO $install$
BEGIN
 IF current_schema() <> 'crm' OR to_regclass('sprofile.crm_service_directory') IS NULL THEN RETURN; END IF;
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
 END AS channel_issue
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
