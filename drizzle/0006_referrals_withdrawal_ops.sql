CREATE TABLE "api_usage_hourly" (
	"bucket" timestamp with time zone NOT NULL,
	"client_id" text NOT NULL,
	"subject_key" text NOT NULL,
	"route" text NOT NULL,
	"ok" integer DEFAULT 0 NOT NULL,
	"client_error" integer DEFAULT 0 NOT NULL,
	"server_error" integer DEFAULT 0 NOT NULL,
	CONSTRAINT "api_usage_hourly_bucket_client_id_subject_key_route_pk" PRIMARY KEY("bucket","client_id","subject_key","route")
);
--> statement-breakpoint
CREATE TABLE "privy_cleanup_queue" (
	"privy_user_id" text PRIMARY KEY NOT NULL,
	"attempts" smallint DEFAULT 0 NOT NULL,
	"next_attempt_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_error" text
);
--> statement-breakpoint
CREATE TABLE "referrals" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"referrer_subject_id" uuid NOT NULL,
	"referee_subject_id" uuid NOT NULL,
	"status" text DEFAULT 'attributed' NOT NULL,
	"void_reason" text,
	"source" text NOT NULL,
	"attributed_at" timestamp with time zone DEFAULT now() NOT NULL,
	"rewarded_at" timestamp with time zone,
	CONSTRAINT "referrals_referee_subject_id_unique" UNIQUE("referee_subject_id"),
	CONSTRAINT "referrals_not_self_ck" CHECK ("referrals"."referrer_subject_id" <> "referrals"."referee_subject_id"),
	CONSTRAINT "referrals_status_ck" CHECK ("referrals"."status" IN ('attributed', 'rewarded', 'void')),
	CONSTRAINT "referrals_void_ck" CHECK (("referrals"."status" = 'void') = ("referrals"."void_reason" IS NOT NULL)),
	CONSTRAINT "referrals_void_reason_ck" CHECK ("referrals"."void_reason" IS NULL OR "referrals"."void_reason" IN ('referrer_withdrawn', 'referral_quest_unavailable', 'referrer_limit_reached')),
	CONSTRAINT "referrals_source_ck" CHECK ("referrals"."source" IN ('consent', 'api', 'link'))
);
--> statement-breakpoint
ALTER TABLE "referrals" ADD CONSTRAINT "referrals_referrer_subject_id_subjects_id_fk" FOREIGN KEY ("referrer_subject_id") REFERENCES "public"."subjects"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "referrals" ADD CONSTRAINT "referrals_referee_subject_id_subjects_id_fk" FOREIGN KEY ("referee_subject_id") REFERENCES "public"."subjects"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "api_usage_bucket_idx" ON "api_usage_hourly" USING btree ("bucket");--> statement-breakpoint
CREATE INDEX "privy_cleanup_next_idx" ON "privy_cleanup_queue" USING btree ("next_attempt_at");--> statement-breakpoint
CREATE INDEX "referrals_referrer_idx" ON "referrals" USING btree ("referrer_subject_id","status");