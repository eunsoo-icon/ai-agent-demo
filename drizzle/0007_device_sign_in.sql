CREATE TABLE "device_authorizations" (
	"device_code_hash" text PRIMARY KEY NOT NULL,
	"user_code_hash" text NOT NULL,
	"agent_name" text,
	"scopes" text[] NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"interval_sec" integer NOT NULL,
	"last_polled_at" timestamp with time zone,
	"decision" text,
	"decided_at" timestamp with time zone,
	"account_id" uuid,
	"approved_scopes" text[],
	"duration_sec" integer,
	"issued_at" timestamp with time zone,
	CONSTRAINT "device_authorizations_user_code_hash_unique" UNIQUE("user_code_hash"),
	CONSTRAINT "device_decision_ck" CHECK (("device_authorizations"."decision" IS NULL OR "device_authorizations"."decision" IN ('approved', 'denied')) AND ("device_authorizations"."decision" IS NULL) = ("device_authorizations"."decided_at" IS NULL)),
	CONSTRAINT "device_approved_ck" CHECK ((("device_authorizations"."decision" = 'approved') IS TRUE) = ("device_authorizations"."account_id" IS NOT NULL AND "device_authorizations"."approved_scopes" IS NOT NULL AND "device_authorizations"."duration_sec" IS NOT NULL)),
	CONSTRAINT "device_issued_ck" CHECK ("device_authorizations"."issued_at" IS NULL OR ("device_authorizations"."decision" = 'approved') IS TRUE)
);
--> statement-breakpoint
ALTER TABLE "oauth_grants" DROP CONSTRAINT "grants_revoked_ck";--> statement-breakpoint
ALTER TABLE "settings" DROP CONSTRAINT "settings_key_ck";--> statement-breakpoint
ALTER TABLE "oauth_grants" ADD COLUMN "kind" text DEFAULT 'poppy' NOT NULL;--> statement-breakpoint
ALTER TABLE "oauth_grants" ADD COLUMN "agent_name" text;--> statement-breakpoint
ALTER TABLE "oauth_grants" ADD COLUMN "expires_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "device_authorizations" ADD CONSTRAINT "device_authorizations_account_id_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "public"."accounts"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "device_authorizations_expires_idx" ON "device_authorizations" USING btree ("expires_at");--> statement-breakpoint
CREATE INDEX "device_authorizations_account_idx" ON "device_authorizations" USING btree ("account_id");--> statement-breakpoint
ALTER TABLE "oauth_grants" ADD CONSTRAINT "grants_kind_ck" CHECK ("oauth_grants"."kind" IN ('poppy', 'device') AND ("oauth_grants"."kind" = 'device') = ("oauth_grants"."expires_at" IS NOT NULL));--> statement-breakpoint
ALTER TABLE "oauth_grants" ADD CONSTRAINT "grants_revoked_ck" CHECK (("oauth_grants"."revoked_at" IS NULL) = ("oauth_grants"."revoked_reason" IS NULL) AND ("oauth_grants"."revoked_reason" IS NULL OR "oauth_grants"."revoked_reason" IN ('agent_revoked', 'user_disconnected', 'refresh_reuse', 'code_reuse', 'account_withdrawn', 'superseded')));--> statement-breakpoint
ALTER TABLE "settings" ADD CONSTRAINT "settings_key_ck" CHECK ("settings"."key" IN ('execution_kill_switch', 'global_gas_budget_wei', 'device_sign_in_disabled'));