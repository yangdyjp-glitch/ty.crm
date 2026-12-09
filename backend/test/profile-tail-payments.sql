-- Run only in a disposable, empty local database named crm_test_tail.
\set ON_ERROR_STOP on
BEGIN;
DO $$ BEGIN IF current_database() <> 'crm_test_tail' THEN RAISE EXCEPTION 'Disposable test database required'; END IF; END $$;
CREATE SCHEMA crm;
SET LOCAL search_path=crm;
CREATE ROLE tyai_sprofile;
CREATE TABLE "Customer" (id int PRIMARY KEY, "deletedAt" date);
CREATE TABLE "Order" (id int PRIMARY KEY, "customerId" int, status text, "deletedAt" date,
  "profileSyncEnabled" boolean, currency text, "receivableAmount" numeric);
CREATE TABLE "Payment" (id int GENERATED ALWAYS AS IDENTITY PRIMARY KEY, "orderId" int, amount numeric,
  currency text, "confirmStatus" text, remark text, "deletedAt" date);
CREATE TABLE "OrderProfileService" ("orderId" int, "serviceId" text, PRIMARY KEY ("orderId","serviceId"));
INSERT INTO "Customer" VALUES (1,NULL),(2,CURRENT_DATE);
INSERT INTO "Order" SELECT n,1,'IN_SERVICE',NULL,true,'JPY',100 FROM generate_series(1,18) n;
UPDATE "Order" SET status='CANCELLED' WHERE id=7;
UPDATE "Order" SET status='REFUNDED' WHERE id=8;
UPDATE "Order" SET "profileSyncEnabled"=false WHERE id=9;
UPDATE "Order" SET "deletedAt"=CURRENT_DATE WHERE id=10;
UPDATE "Order" SET "customerId"=2 WHERE id=11;
INSERT INTO "OrderProfileService" SELECT n,'s'||n FROM generate_series(1,18) n WHERE n<>12;
INSERT INTO "OrderProfileService" VALUES (1,'both-none-received'),(3,'both-none-received'),
 (4,'partial-info'),(2,'partial-info'),(7,'with-stopped'),(1,'with-stopped'),
 (8,'all-stopped'),(7,'all-stopped'),(3,'shared');
INSERT INTO "Payment" ("orderId",amount,currency,"confirmStatus",remark) VALUES
 (1,100,'JPY','PENDING','首款'),(2,70,'JPY','CONFIRMED','首款'),(2,30,'JPY','PENDING','尾款'),
 (3,60,'JPY','PENDING','首款'),(3,40,'JPY','CONFIRMED',' 尾款 '),
 (4,30,'JPY','CONFIRMED','首款'),(5,50,'JPY','CONFIRMED','首款'),(5,50,'JPY','CONFIRMED','第二期'),
 (6,100,'JPY','PROBLEM','首款'),(9,100,'JPY','PENDING','首款'),(10,100,'JPY','PENDING','首款'),
 (11,100,'JPY','PENDING','首款'),(12,100,'JPY','PENDING','首款'),
 (13,50,'JPY','CONFIRMED','首款'),(13,50,'CNY','CONFIRMED','尾款'),
 (14,40,'JPY','PENDING','首款'),(14,30,'JPY','CONFIRMED','尾款'),(14,30,'JPY','PENDING','尾款'),
 (15,100,'JPY','PENDING','首款'),(15,12,'JPY','PENDING','尾款'),
 (17,100,'JPY','CONFIRMED','手工修改说明'),(18,60,'JPY','CONFIRMED','首款'),(18,30,'JPY','CONFIRMED','尾款');
UPDATE "Payment" SET "deletedAt"=CURRENT_DATE WHERE "orderId"=15 AND remark='尾款';
\ir ../scripts/profile-tail-payments.sql
\ir ../scripts/profile-tail-payments.sql
SET LOCAL ROLE tyai_sprofile;
DO $$ DECLARE actual jsonb; expected jsonb; BEGIN
  SELECT jsonb_object_agg(service_id,state) INTO actual FROM crm.profile_service_tail_payments;
  expected:='{"s1":"none","s2":"pending","s3":"received","s4":"review","s5":"review","s6":"review","s7":"stopped","s8":"stopped",
    "s13":"review","s14":"pending","s15":"none","s16":"review","s17":"review","s18":"review",
    "both-none-received":"received","partial-info":"pending","with-stopped":"review","all-stopped":"stopped","shared":"received"}';
  IF actual IS DISTINCT FROM expected THEN RAISE EXCEPTION 'Unexpected mapping %',actual; END IF;
  IF has_table_privilege(current_user,'crm."Payment"','SELECT') OR has_table_privilege(current_user,'crm.profile_service_tail_payments','UPDATE') THEN
    RAISE EXCEPTION 'Unexpected financial privileges'; END IF;
  IF (SELECT array_agg(column_name::text ORDER BY ordinal_position) FROM information_schema.columns
    WHERE table_schema='crm' AND table_name='profile_service_tail_payments') IS DISTINCT FROM ARRAY['service_id','state']
    THEN RAISE EXCEPTION 'Unexpected exposed columns'; END IF;
END $$;
RESET ROLE;
UPDATE "Payment" SET "confirmStatus"='CONFIRMED' WHERE "orderId"=2 AND remark='尾款';
DO $$ BEGIN IF (SELECT state FROM profile_service_tail_payments WHERE service_id='s2') IS DISTINCT FROM 'received'
 THEN RAISE EXCEPTION 'Confirmation did not propagate'; END IF; END $$;
UPDATE "Order" SET "profileSyncEnabled"=false WHERE id=2;
DO $$ BEGIN IF EXISTS(SELECT 1 FROM profile_service_tail_payments WHERE service_id='s2') THEN RAISE EXCEPTION 'Opt-out not applied'; END IF; END $$;
ROLLBACK;
