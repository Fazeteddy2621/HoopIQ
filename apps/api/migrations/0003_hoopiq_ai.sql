CREATE TYPE "public"."ai_event_status" AS ENUM('suggested', 'confirmed', 'rejected');--> statement-breakpoint
CREATE TYPE "public"."ai_run_status" AS ENUM('queued', 'running', 'complete', 'failed', 'cancelled');--> statement-breakpoint
CREATE TYPE "public"."clip_category" AS ENUM('offense', 'defense', 'hustle', 'other');--> statement-breakpoint
CREATE TYPE "public"."reel_kind" AS ENUM('best', 'offense', 'defense', 'hustle', 'complete_game', 'last5', 'last10', 'season', 'custom');--> statement-breakpoint
CREATE TABLE "ai_conversations" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"team_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"title" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "ai_events" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"run_id" uuid NOT NULL,
	"video_id" uuid NOT NULL,
	"team_id" uuid NOT NULL,
	"track_id" uuid,
	"type" "game_event_type" NOT NULL,
	"team" text NOT NULL,
	"video_ms" integer NOT NULL,
	"confidence" real NOT NULL,
	"jersey_number" text,
	"jersey_confidence" real,
	"suggested_player_id" uuid,
	"identity" text NOT NULL,
	"identity_reason" text,
	"turnover_type" "turnover_type",
	"value" integer,
	"description" text NOT NULL,
	"status" "ai_event_status" DEFAULT 'suggested' NOT NULL,
	"reviewed_by" uuid,
	"reviewed_at" timestamp with time zone,
	"confirmed_type" "game_event_type",
	"confirmed_player_id" uuid,
	"corrected" boolean DEFAULT false NOT NULL,
	"game_event_id" uuid,
	"matched_existing" boolean DEFAULT false NOT NULL,
	"reject_reason" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "ai_events_conf_ck" CHECK ("ai_events"."confidence" between 0 and 1)
);
--> statement-breakpoint
CREATE TABLE "ai_messages" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"conversation_id" uuid NOT NULL,
	"role" text NOT NULL,
	"content" text NOT NULL,
	"transcript" jsonb NOT NULL,
	"citations" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"tools_used" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"status" text DEFAULT 'complete' NOT NULL,
	"error" text,
	"usage" jsonb,
	"model" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "ai_reports" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"team_id" uuid NOT NULL,
	"player_id" uuid,
	"game_id" uuid,
	"kind" text NOT NULL,
	"title" text NOT NULL,
	"body" text NOT NULL,
	"citations" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"tools_used" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"model" text NOT NULL,
	"usage" jsonb NOT NULL,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "ai_runs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"video_id" uuid NOT NULL,
	"team_id" uuid NOT NULL,
	"status" "ai_run_status" DEFAULT 'queued' NOT NULL,
	"provider" text NOT NULL,
	"model" text NOT NULL,
	"start_ms" integer NOT NULL,
	"end_ms" integer NOT NULL,
	"done_ms" integer NOT NULL,
	"our_jersey" text NOT NULL,
	"opp_jersey" text NOT NULL,
	"frames_analyzed" integer DEFAULT 0 NOT NULL,
	"windows_total" integer NOT NULL,
	"windows_done" integer DEFAULT 0 NOT NULL,
	"usage" jsonb NOT NULL,
	"error" text,
	"attempts" integer DEFAULT 0 NOT NULL,
	"requested_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"started_at" timestamp with time zone,
	"finished_at" timestamp with time zone,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "highlight_clips" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"team_id" uuid NOT NULL,
	"video_id" uuid NOT NULL,
	"game_id" uuid,
	"ai_event_id" uuid,
	"player_id" uuid,
	"event_type" "game_event_type",
	"category" "clip_category" NOT NULL,
	"title" text NOT NULL,
	"start_ms" integer NOT NULL,
	"end_ms" integer NOT NULL,
	"event_ms" integer NOT NULL,
	"verified" boolean NOT NULL,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "highlight_clips_range_ck" CHECK ("highlight_clips"."start_ms" >= 0 and "highlight_clips"."end_ms" > "highlight_clips"."start_ms")
);
--> statement-breakpoint
CREATE TABLE "highlight_reels" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"team_id" uuid NOT NULL,
	"player_id" uuid,
	"game_id" uuid,
	"kind" "reel_kind" NOT NULL,
	"title" text NOT NULL,
	"export_status" text DEFAULT 'none' NOT NULL,
	"export_progress" real DEFAULT 0 NOT NULL,
	"export_key" text,
	"export_error" text,
	"exported_version" integer,
	"version" integer DEFAULT 1 NOT NULL,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "player_tracks" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"run_id" uuid NOT NULL,
	"video_id" uuid NOT NULL,
	"label" text NOT NULL,
	"team" text NOT NULL,
	"jersey_number" text,
	"jersey_confidence" real,
	"appearance" text,
	"player_id" uuid,
	"identity" text NOT NULL,
	"identity_reason" text,
	"first_ms" integer NOT NULL,
	"last_ms" integer NOT NULL,
	"corrected_by" uuid
);
--> statement-breakpoint
CREATE TABLE "reel_items" (
	"reel_id" uuid NOT NULL,
	"position" integer NOT NULL,
	"clip_id" uuid NOT NULL,
	"start_ms" integer NOT NULL,
	"end_ms" integer NOT NULL,
	CONSTRAINT "reel_items_reel_id_position_pk" PRIMARY KEY("reel_id","position"),
	CONSTRAINT "reel_items_range_ck" CHECK ("reel_items"."start_ms" >= 0 and "reel_items"."end_ms" > "reel_items"."start_ms")
);
--> statement-breakpoint
DROP INDEX "game_events_ai_event_uq";--> statement-breakpoint
ALTER TABLE "ai_conversations" ADD CONSTRAINT "ai_conversations_team_id_teams_id_fk" FOREIGN KEY ("team_id") REFERENCES "public"."teams"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ai_conversations" ADD CONSTRAINT "ai_conversations_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ai_events" ADD CONSTRAINT "ai_events_run_id_ai_runs_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."ai_runs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ai_events" ADD CONSTRAINT "ai_events_video_id_videos_id_fk" FOREIGN KEY ("video_id") REFERENCES "public"."videos"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ai_events" ADD CONSTRAINT "ai_events_team_id_teams_id_fk" FOREIGN KEY ("team_id") REFERENCES "public"."teams"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ai_events" ADD CONSTRAINT "ai_events_track_id_player_tracks_id_fk" FOREIGN KEY ("track_id") REFERENCES "public"."player_tracks"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ai_events" ADD CONSTRAINT "ai_events_suggested_player_id_players_id_fk" FOREIGN KEY ("suggested_player_id") REFERENCES "public"."players"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ai_events" ADD CONSTRAINT "ai_events_reviewed_by_users_id_fk" FOREIGN KEY ("reviewed_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ai_events" ADD CONSTRAINT "ai_events_confirmed_player_id_players_id_fk" FOREIGN KEY ("confirmed_player_id") REFERENCES "public"."players"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ai_messages" ADD CONSTRAINT "ai_messages_conversation_id_ai_conversations_id_fk" FOREIGN KEY ("conversation_id") REFERENCES "public"."ai_conversations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ai_reports" ADD CONSTRAINT "ai_reports_team_id_teams_id_fk" FOREIGN KEY ("team_id") REFERENCES "public"."teams"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ai_reports" ADD CONSTRAINT "ai_reports_player_id_players_id_fk" FOREIGN KEY ("player_id") REFERENCES "public"."players"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ai_reports" ADD CONSTRAINT "ai_reports_game_id_games_id_fk" FOREIGN KEY ("game_id") REFERENCES "public"."games"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ai_reports" ADD CONSTRAINT "ai_reports_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ai_runs" ADD CONSTRAINT "ai_runs_video_id_videos_id_fk" FOREIGN KEY ("video_id") REFERENCES "public"."videos"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ai_runs" ADD CONSTRAINT "ai_runs_team_id_teams_id_fk" FOREIGN KEY ("team_id") REFERENCES "public"."teams"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ai_runs" ADD CONSTRAINT "ai_runs_requested_by_users_id_fk" FOREIGN KEY ("requested_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "highlight_clips" ADD CONSTRAINT "highlight_clips_team_id_teams_id_fk" FOREIGN KEY ("team_id") REFERENCES "public"."teams"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "highlight_clips" ADD CONSTRAINT "highlight_clips_video_id_videos_id_fk" FOREIGN KEY ("video_id") REFERENCES "public"."videos"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "highlight_clips" ADD CONSTRAINT "highlight_clips_game_id_games_id_fk" FOREIGN KEY ("game_id") REFERENCES "public"."games"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "highlight_clips" ADD CONSTRAINT "highlight_clips_ai_event_id_ai_events_id_fk" FOREIGN KEY ("ai_event_id") REFERENCES "public"."ai_events"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "highlight_clips" ADD CONSTRAINT "highlight_clips_player_id_players_id_fk" FOREIGN KEY ("player_id") REFERENCES "public"."players"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "highlight_clips" ADD CONSTRAINT "highlight_clips_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "highlight_reels" ADD CONSTRAINT "highlight_reels_team_id_teams_id_fk" FOREIGN KEY ("team_id") REFERENCES "public"."teams"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "highlight_reels" ADD CONSTRAINT "highlight_reels_player_id_players_id_fk" FOREIGN KEY ("player_id") REFERENCES "public"."players"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "highlight_reels" ADD CONSTRAINT "highlight_reels_game_id_games_id_fk" FOREIGN KEY ("game_id") REFERENCES "public"."games"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "highlight_reels" ADD CONSTRAINT "highlight_reels_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "player_tracks" ADD CONSTRAINT "player_tracks_run_id_ai_runs_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."ai_runs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "player_tracks" ADD CONSTRAINT "player_tracks_video_id_videos_id_fk" FOREIGN KEY ("video_id") REFERENCES "public"."videos"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "player_tracks" ADD CONSTRAINT "player_tracks_player_id_players_id_fk" FOREIGN KEY ("player_id") REFERENCES "public"."players"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "player_tracks" ADD CONSTRAINT "player_tracks_corrected_by_users_id_fk" FOREIGN KEY ("corrected_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "reel_items" ADD CONSTRAINT "reel_items_reel_id_highlight_reels_id_fk" FOREIGN KEY ("reel_id") REFERENCES "public"."highlight_reels"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "reel_items" ADD CONSTRAINT "reel_items_clip_id_highlight_clips_id_fk" FOREIGN KEY ("clip_id") REFERENCES "public"."highlight_clips"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "ai_conversations_user_idx" ON "ai_conversations" USING btree ("team_id","user_id","updated_at");--> statement-breakpoint
CREATE INDEX "ai_events_video_idx" ON "ai_events" USING btree ("video_id","video_ms");--> statement-breakpoint
CREATE INDEX "ai_events_team_status_idx" ON "ai_events" USING btree ("team_id","status");--> statement-breakpoint
CREATE INDEX "ai_messages_conv_idx" ON "ai_messages" USING btree ("conversation_id","created_at");--> statement-breakpoint
CREATE INDEX "ai_reports_team_idx" ON "ai_reports" USING btree ("team_id","created_at");--> statement-breakpoint
CREATE INDEX "ai_runs_video_idx" ON "ai_runs" USING btree ("video_id","created_at");--> statement-breakpoint
CREATE INDEX "highlight_clips_team_idx" ON "highlight_clips" USING btree ("team_id","player_id");--> statement-breakpoint
CREATE UNIQUE INDEX "highlight_clips_ai_uq" ON "highlight_clips" USING btree ("ai_event_id") WHERE "highlight_clips"."ai_event_id" is not null;--> statement-breakpoint
CREATE INDEX "highlight_reels_team_idx" ON "highlight_reels" USING btree ("team_id","created_at");--> statement-breakpoint
CREATE INDEX "player_tracks_video_idx" ON "player_tracks" USING btree ("video_id","first_ms");--> statement-breakpoint
CREATE UNIQUE INDEX "game_events_ai_event_uq" ON "game_events" USING btree ("ai_event_id") WHERE "game_events"."ai_event_id" is not null and "game_events"."voided_at" is null;