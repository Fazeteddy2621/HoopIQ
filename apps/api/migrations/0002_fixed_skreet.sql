CREATE TYPE "public"."job_status" AS ENUM('queued', 'running', 'complete', 'failed');--> statement-breakpoint
CREATE TYPE "public"."video_status" AS ENUM('uploading', 'queued', 'processing', 'ready', 'failed');--> statement-breakpoint
CREATE TABLE "video_jobs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"video_id" uuid NOT NULL,
	"status" "job_status" DEFAULT 'queued' NOT NULL,
	"stage" text DEFAULT 'queued' NOT NULL,
	"progress" real DEFAULT 0 NOT NULL,
	"eta_seconds" integer,
	"error" text,
	"attempts" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"started_at" timestamp with time zone,
	"finished_at" timestamp with time zone,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "video_periods" (
	"video_id" uuid NOT NULL,
	"period" integer NOT NULL,
	"start_ms" integer NOT NULL,
	"end_ms" integer,
	"updated_by" uuid,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "video_periods_video_id_period_pk" PRIMARY KEY("video_id","period"),
	CONSTRAINT "video_periods_period_ck" CHECK ("video_periods"."period" between 1 and 20),
	CONSTRAINT "video_periods_range_ck" CHECK ("video_periods"."start_ms" >= 0 and ("video_periods"."end_ms" is null or "video_periods"."end_ms" > "video_periods"."start_ms"))
);
--> statement-breakpoint
CREATE TABLE "video_segments" (
	"video_id" uuid NOT NULL,
	"index" integer NOT NULL,
	"start_ms" integer NOT NULL,
	"end_ms" integer NOT NULL,
	"analysis_status" text DEFAULT 'pending' NOT NULL,
	CONSTRAINT "video_segments_video_id_index_pk" PRIMARY KEY("video_id","index")
);
--> statement-breakpoint
CREATE TABLE "video_upload_parts" (
	"video_id" uuid NOT NULL,
	"part_number" integer NOT NULL,
	"size" integer NOT NULL,
	"sha256" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "video_upload_parts_video_id_part_number_pk" PRIMARY KEY("video_id","part_number")
);
--> statement-breakpoint
CREATE TABLE "videos" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"team_id" uuid NOT NULL,
	"game_id" uuid,
	"title" text NOT NULL,
	"original_filename" text NOT NULL,
	"content_type" text NOT NULL,
	"size_bytes" bigint NOT NULL,
	"file_last_modified" bigint,
	"part_size" integer NOT NULL,
	"part_count" integer NOT NULL,
	"status" "video_status" DEFAULT 'uploading' NOT NULL,
	"storage_key" text,
	"poster_key" text,
	"sprite_key" text,
	"sprite" jsonb,
	"proxy_key" text,
	"duration_ms" integer,
	"width" integer,
	"height" integer,
	"video_codec" text,
	"audio_codec" text,
	"fps" real,
	"recorded_at" timestamp with time zone,
	"video_start_at" timestamp with time zone,
	"break_suggestions" jsonb,
	"error" text,
	"uploaded_by" uuid,
	"consent_at" timestamp with time zone NOT NULL,
	"uploaded_at" timestamp with time zone,
	"ready_at" timestamp with time zone,
	"version" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "video_jobs" ADD CONSTRAINT "video_jobs_video_id_videos_id_fk" FOREIGN KEY ("video_id") REFERENCES "public"."videos"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "video_periods" ADD CONSTRAINT "video_periods_video_id_videos_id_fk" FOREIGN KEY ("video_id") REFERENCES "public"."videos"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "video_periods" ADD CONSTRAINT "video_periods_updated_by_users_id_fk" FOREIGN KEY ("updated_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "video_segments" ADD CONSTRAINT "video_segments_video_id_videos_id_fk" FOREIGN KEY ("video_id") REFERENCES "public"."videos"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "video_upload_parts" ADD CONSTRAINT "video_upload_parts_video_id_videos_id_fk" FOREIGN KEY ("video_id") REFERENCES "public"."videos"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "videos" ADD CONSTRAINT "videos_team_id_teams_id_fk" FOREIGN KEY ("team_id") REFERENCES "public"."teams"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "videos" ADD CONSTRAINT "videos_game_id_games_id_fk" FOREIGN KEY ("game_id") REFERENCES "public"."games"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "videos" ADD CONSTRAINT "videos_uploaded_by_users_id_fk" FOREIGN KEY ("uploaded_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "video_jobs_video_idx" ON "video_jobs" USING btree ("video_id","created_at");--> statement-breakpoint
CREATE INDEX "videos_team_idx" ON "videos" USING btree ("team_id","created_at");--> statement-breakpoint
CREATE INDEX "videos_game_idx" ON "videos" USING btree ("game_id");--> statement-breakpoint
ALTER TABLE "notes" ADD CONSTRAINT "notes_video_id_videos_id_fk" FOREIGN KEY ("video_id") REFERENCES "public"."videos"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "notes_video_idx" ON "notes" USING btree ("video_id");