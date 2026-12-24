CREATE TABLE `event_settings` (
	`enabled_modules` json,
	`id` int NOT NULL,
	`connect_across` enum('token_kinds','groups') NOT NULL,
	`challenge` enum('random','dice','reaction') NOT NULL DEFAULT 'random',
	`phrase` varchar(255),
	`showcase` boolean NOT NULL DEFAULT false,
	CONSTRAINT `event_settings_id` PRIMARY KEY(`id`)
);
--> statement-breakpoint
CREATE TABLE `group_allocation` (
	`id` int NOT NULL,
	`started_at` varchar(24),
	CONSTRAINT `group_allocation_id` PRIMARY KEY(`id`)
);
--> statement-breakpoint
CREATE TABLE `group_members` (
	`user_id` varchar(128) NOT NULL,
	`group_id` varchar(36),
	`joined_at` varchar(24) NOT NULL,
	`placed_at` varchar(24),
	`how` enum('allocated','latecomer','organizer'),
	CONSTRAINT `group_members_user_id` PRIMARY KEY(`user_id`)
);
--> statement-breakpoint
CREATE TABLE `participant_groups` (
	`id` varchar(36) NOT NULL,
	`name` varchar(80) NOT NULL,
	`tags` json NOT NULL,
	`location` text,
	`capacity` int,
	`created_at` varchar(24) NOT NULL,
	CONSTRAINT `participant_groups_id` PRIMARY KEY(`id`),
	CONSTRAINT `participant_groups_name_unique` UNIQUE(`name`)
);
--> statement-breakpoint
CREATE TABLE `passport_stations` (
	`station_id` varchar(64) NOT NULL,
	`name` text NOT NULL,
	`location` text,
	`points` int NOT NULL DEFAULT 1,
	`link` text,
	`added_at` varchar(24) NOT NULL,
	CONSTRAINT `passport_stations_station_id` PRIMARY KEY(`station_id`)
);
--> statement-breakpoint
CREATE TABLE `phrase_words` (
	`user_id` varchar(128) NOT NULL,
	`position` int NOT NULL,
	CONSTRAINT `phrase_words_user_id` PRIMARY KEY(`user_id`)
);
--> statement-breakpoint
CREATE TABLE `stations` (
	`id` varchar(64) NOT NULL,
	`label` text NOT NULL,
	`api_key_hash` varchar(64) NOT NULL,
	`disabled_at` varchar(24),
	`created_at` varchar(24) NOT NULL,
	`last_seen_at` varchar(24),
	`firmware_version` varchar(64),
	`buffered_taps` int,
	`reader_ok` boolean,
	`game` varchar(64),
	`booth` text,
	CONSTRAINT `stations_id` PRIMARY KEY(`id`),
	CONSTRAINT `stations_api_key_hash_unique` UNIQUE(`api_key_hash`)
);
--> statement-breakpoint
-- TiDB must allocate tap IDs in order. Drizzle cannot express AUTO_ID_CACHE.
CREATE TABLE `taps` (
	`id` int AUTO_INCREMENT NOT NULL,
	`station_id` varchar(64) NOT NULL,
	`client_tap_id` varchar(128) NOT NULL,
	`user_id` varchar(128) NOT NULL,
	`source` enum('nfc','qr_fallback') NOT NULL DEFAULT 'nfc',
	`status` enum('accepted','cooldown','no_game') NOT NULL,
	`tapped_at` varchar(24),
	`received_at` varchar(24) NOT NULL,
	`game` varchar(64),
	CONSTRAINT `taps_id` PRIMARY KEY(`id`),
	CONSTRAINT `taps_station_client_tap_id_uidx` UNIQUE(`station_id`,`client_tap_id`)
) /*T! AUTO_ID_CACHE=1 */;
--> statement-breakpoint
CREATE TABLE `used_login_links` (
	`jti` varchar(32) NOT NULL,
	`expires_at` varchar(24) NOT NULL,
	CONSTRAINT `used_login_links_jti` PRIMARY KEY(`jti`)
);
--> statement-breakpoint
CREATE TABLE `user_kinds` (
	`user_id` varchar(128) NOT NULL,
	`kind` varchar(32) NOT NULL,
	`created_at` varchar(24) NOT NULL,
	CONSTRAINT `user_kinds_user_id` PRIMARY KEY(`user_id`)
);
--> statement-breakpoint
CREATE TABLE `users` (
	`id` varchar(128) NOT NULL,
	`display_name` text NOT NULL,
	`name_set_at` varchar(24),
	`bio` text,
	`contact_line` text,
	`avatar` json,
	`created_at` varchar(24) NOT NULL,
	CONSTRAINT `users_id` PRIMARY KEY(`id`)
);
--> statement-breakpoint
CREATE TABLE `answers` (
	`user_id` varchar(128) NOT NULL,
	`choices` json NOT NULL,
	`fixed_at` varchar(24),
	CONSTRAINT `answers_user_id` PRIMARY KEY(`user_id`)
);
--> statement-breakpoint
CREATE TABLE `connections` (
	`id` varchar(36) NOT NULL,
	`user_a` varchar(128) NOT NULL,
	`user_b` varchar(128) NOT NULL,
	`kind_a` varchar(32),
	`kind_b` varchar(32),
	`connected_at` varchar(24) NOT NULL,
	`match_percent` int,
	`roll_a` int,
	`roll_b` int,
	`game` varchar(8),
	`reaction_a_ms` int,
	`reaction_b_ms` int,
	`reaction_a_at` varchar(24),
	`reaction_b_at` varchar(24),
	`shared` json NOT NULL,
	CONSTRAINT `connections_user_a_user_b_pk` PRIMARY KEY(`user_a`,`user_b`),
	CONSTRAINT `connections_id_idx` UNIQUE(`id`)
);
--> statement-breakpoint
CREATE TABLE `meeting_halves` (
	`user_a` varchar(128) NOT NULL,
	`user_b` varchar(128) NOT NULL,
	`a_met_at` varchar(24),
	`b_met_at` varchar(24),
	`request_id` varchar(36),
	CONSTRAINT `meeting_halves_user_a_user_b_pk` PRIMARY KEY(`user_a`,`user_b`),
	CONSTRAINT `meeting_halves_request_id_idx` UNIQUE(`request_id`)
);
--> statement-breakpoint
CREATE TABLE `duel_round_players` (
	`round_id` varchar(36) NOT NULL,
	`user_id` varchar(128) NOT NULL,
	`joined_at` varchar(24) NOT NULL,
	`won` boolean NOT NULL DEFAULT false,
	`team` varchar(1),
	CONSTRAINT `duel_round_players_round_id_user_id_pk` PRIMARY KEY(`round_id`,`user_id`)
);
--> statement-breakpoint
CREATE TABLE `duel_rounds` (
	`id` varchar(36) NOT NULL,
	`station_id` varchar(64) NOT NULL,
	`opened_at` varchar(24) NOT NULL,
	`closes_at` varchar(24) NOT NULL,
	`ended_at` varchar(24),
	`formed_at` varchar(24),
	`challenge` varchar(8),
	CONSTRAINT `duel_rounds_id` PRIMARY KEY(`id`)
);
--> statement-breakpoint
CREATE TABLE `duels` (
	`id` varchar(36) NOT NULL,
	`round_id` varchar(36) NOT NULL,
	`user_a` varchar(128) NOT NULL,
	`user_b` varchar(128) NOT NULL,
	`roll_a` int,
	`roll_b` int,
	`reaction_a_ms` int,
	`reaction_b_ms` int,
	`reaction_a_at` varchar(24),
	`reaction_b_at` varchar(24),
	CONSTRAINT `duels_id` PRIMARY KEY(`id`)
);
--> statement-breakpoint
CREATE TABLE `relay_games` (
	`id` varchar(36) NOT NULL,
	`started_at` varchar(24) NOT NULL,
	`station_a` varchar(64) NOT NULL,
	`station_b` varchar(64) NOT NULL,
	`groups_playing` int NOT NULL,
	`transfers_needed` int NOT NULL,
	`last_moved_at` varchar(24) NOT NULL,
	`last_tap_at` varchar(24) NOT NULL,
	`ended_at` varchar(24),
	`ended_how` varchar(8),
	CONSTRAINT `relay_games_id` PRIMARY KEY(`id`)
);
--> statement-breakpoint
CREATE TABLE `relay_lock` (
	`id` int NOT NULL,
	CONSTRAINT `relay_lock_id` PRIMARY KEY(`id`)
);
--> statement-breakpoint
CREATE TABLE `relay_transfers` (
	`id` varchar(36) NOT NULL,
	`game_id` varchar(36) NOT NULL,
	`from_station_id` varchar(64) NOT NULL,
	`to_station_id` varchar(64) NOT NULL,
	`from_group_id` varchar(36) NOT NULL,
	`to_group_id` varchar(36) NOT NULL,
	`called_at` varchar(24) NOT NULL,
	`closes_at` varchar(24) NOT NULL,
	`completed_at` varchar(24),
	CONSTRAINT `relay_transfers_id` PRIMARY KEY(`id`)
);
--> statement-breakpoint
CREATE TABLE `open_seat_lock` (
	`id` int NOT NULL,
	CONSTRAINT `open_seat_lock_id` PRIMARY KEY(`id`)
);
--> statement-breakpoint
CREATE TABLE `open_seats` (
	`id` varchar(36) NOT NULL,
	`station_id` varchar(64) NOT NULL,
	`sitter_id` varchar(128) NOT NULL,
	`opened_at` varchar(24) NOT NULL,
	`closes_at` varchar(24) NOT NULL,
	`taker_id` varchar(128),
	`taken_at` varchar(24),
	`prompt` json,
	`request_id` varchar(36),
	`accepted_at` varchar(24),
	CONSTRAINT `open_seats_id` PRIMARY KEY(`id`)
);
--> statement-breakpoint
CREATE TABLE `hint_hunt_players` (
	`round_id` varchar(36) NOT NULL,
	`user_id` varchar(128) NOT NULL,
	CONSTRAINT `hint_hunt_players_round_id_user_id_pk` PRIMARY KEY(`round_id`,`user_id`)
);
--> statement-breakpoint
CREATE TABLE `hint_hunt_rounds` (
	`id` varchar(36) NOT NULL,
	`station_id` varchar(64) NOT NULL,
	`opened_at` varchar(24) NOT NULL,
	`joining_until` varchar(24) NOT NULL,
	`started_at` varchar(24),
	`hints` json NOT NULL,
	`hints_announced` int NOT NULL DEFAULT 0,
	`tries_left` int NOT NULL,
	`ended_at` varchar(24),
	`ended_how` varchar(16),
	CONSTRAINT `hint_hunt_rounds_id` PRIMARY KEY(`id`)
);
--> statement-breakpoint
ALTER TABLE `passport_stations` ADD CONSTRAINT `passport_stations_station_id_stations_id_fk` FOREIGN KEY (`station_id`) REFERENCES `stations`(`id`) ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `taps` ADD CONSTRAINT `taps_station_id_stations_id_fk` FOREIGN KEY (`station_id`) REFERENCES `stations`(`id`) ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX `group_members_group_id_idx` ON `group_members` (`group_id`);--> statement-breakpoint
CREATE INDEX `taps_station_user_status_idx` ON `taps` (`station_id`,`user_id`,`status`);--> statement-breakpoint
CREATE INDEX `taps_received_at_idx` ON `taps` (`received_at`);--> statement-breakpoint
CREATE INDEX `taps_user_received_at_idx` ON `taps` (`user_id`,`received_at`);--> statement-breakpoint
CREATE INDEX `used_login_links_expires_at_idx` ON `used_login_links` (`expires_at`);--> statement-breakpoint
CREATE INDEX `connections_user_b_idx` ON `connections` (`user_b`);--> statement-breakpoint
CREATE INDEX `connections_connected_at_idx` ON `connections` (`connected_at`);--> statement-breakpoint
CREATE INDEX `meeting_halves_user_b_idx` ON `meeting_halves` (`user_b`);--> statement-breakpoint
CREATE INDEX `duel_round_players_user_idx` ON `duel_round_players` (`user_id`);--> statement-breakpoint
CREATE INDEX `duel_rounds_station_idx` ON `duel_rounds` (`station_id`);--> statement-breakpoint
CREATE INDEX `duels_round_idx` ON `duels` (`round_id`);--> statement-breakpoint
CREATE INDEX `relay_transfers_game_idx` ON `relay_transfers` (`game_id`);--> statement-breakpoint
CREATE INDEX `open_seats_opened_at_idx` ON `open_seats` (`opened_at`);--> statement-breakpoint
CREATE INDEX `open_seats_sitter_idx` ON `open_seats` (`sitter_id`);--> statement-breakpoint
CREATE INDEX `open_seats_taker_idx` ON `open_seats` (`taker_id`);--> statement-breakpoint
CREATE INDEX `open_seats_request_idx` ON `open_seats` (`request_id`);--> statement-breakpoint
CREATE INDEX `hint_hunt_rounds_station` ON `hint_hunt_rounds` (`station_id`,`opened_at`);