-- Only the service identifier and a payment status are shared with S-Profile.
DO $install$
BEGIN
 IF current_schema() <> 'crm' THEN RETURN; END IF;
 CREATE OR REPLACE VIEW crm.profile_service_tail_payments WITH (security_barrier=true) AS
 WITH order_states AS (
   SELECT o.id,
     CASE
       WHEN o.status IN ('REFUNDED','CANCELLED') THEN 'stopped'
       WHEN count(p.id)=0 OR bool_or(p.amount<=0 OR p.currency<>o.currency OR p."confirmStatus"='PROBLEM') THEN 'review'
       WHEN count(*) FILTER (WHERE btrim(p.remark)='尾款' AND p."confirmStatus"='PENDING')>0 THEN 'pending'
       WHEN sum(p.amount) IS DISTINCT FROM o."receivableAmount" THEN 'review'
       WHEN count(*) FILTER (WHERE btrim(p.remark)='尾款')>0
         AND bool_and(p."confirmStatus"='CONFIRMED') FILTER (WHERE btrim(p.remark)='尾款') THEN 'received'
       WHEN count(p.id)=1 AND count(*) FILTER (WHERE btrim(p.remark)='首款')=1 THEN 'none'
       ELSE 'review'
     END AS state
   FROM crm."Order" o JOIN crm."Customer" c ON c.id=o."customerId" AND c."deletedAt" IS NULL
   LEFT JOIN crm."Payment" p ON p."orderId"=o.id AND p."deletedAt" IS NULL
   WHERE o."deletedAt" IS NULL AND o."profileSyncEnabled"
     AND EXISTS (SELECT 1 FROM crm."OrderProfileService" l WHERE l."orderId"=o.id)
   GROUP BY o.id
 )
 SELECT l."serviceId" AS service_id,
   CASE WHEN bool_or(s.state='pending') THEN 'pending'
        WHEN bool_and(s.state='stopped') THEN 'stopped'
        WHEN bool_or(s.state IN ('review','stopped')) THEN 'review'
        WHEN bool_or(s.state='received') THEN 'received'
        ELSE 'none' END AS state
 FROM order_states s JOIN crm."OrderProfileService" l ON l."orderId"=s.id
 GROUP BY l."serviceId";
 REVOKE ALL ON crm.profile_service_tail_payments FROM PUBLIC;
 IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname='tyai_sprofile') THEN
   GRANT USAGE ON SCHEMA crm TO tyai_sprofile;
   GRANT SELECT ON crm.profile_service_tail_payments TO tyai_sprofile;
 END IF;
END $install$;
