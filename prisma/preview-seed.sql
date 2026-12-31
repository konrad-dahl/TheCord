-- Invented data for the preview verb (preview start thecord): the demo users, three servers with their
-- members and channels, and two conversations. Nothing here is real. It holds no messages: the server has none it could read, so
-- an encrypted one can only come from a person's own device.
--
-- The users match the demo login (src/lib/auth-mode.ts, DEMO_USERS): the email is <name>@localhost.local and the
-- azureId is mock-<name>, so the demo_user cookie finds these rows. Every timestamp is relative to the moment the
-- seed runs, so the servers always look recent.

-- termsVersion and termsAcceptedAt: the terms gate (src/lib/terms.ts, TERMS_VERSION). Everyone has accepted the current
-- version (2026-12-17) except two, who see the acceptance screen when picked: Eun accepted an older version (2026-12-01,
-- the terms have changed since), Frida is a new account that has accepted nothing.
INSERT INTO "User" (id, "azureId", email, name, "createdAt", "termsVersion", "termsAcceptedAt") VALUES
  ('00000000-0000-4000-8000-0000000000a1', 'mock-dev',    'dev@localhost.local',    'Dev User', now() - interval '30 days', '2026-12-17', now() - interval '29 days'),
  ('00000000-0000-4000-8000-0000000000a2', 'mock-alice',  'alice@localhost.local',  'Alice',    now() - interval '28 days', '2026-12-17', now() - interval '28 days'),
  ('00000000-0000-4000-8000-0000000000a3', 'mock-bob',    'bob@localhost.local',    'Bob',      now() - interval '27 days', '2026-12-17', now() - interval '27 days'),
  ('00000000-0000-4000-8000-0000000000a4', 'mock-carla',  'carla@localhost.local',  'Carla',    now() - interval '21 days', '2026-12-17', now() - interval '21 days'),
  ('00000000-0000-4000-8000-0000000000a5', 'mock-dmitri', 'dmitri@localhost.local', 'Dmitri',   now() - interval '14 days', '2026-12-17', now() - interval '14 days'),
  -- Eun accepted an older version of the terms: the gate asks again.
  ('00000000-0000-4000-8000-0000000000a6', 'mock-eun',    'eun@localhost.local',    'Eun',      now() - interval '9 days',  '2026-12-01', now() - interval '9 days'),
  -- Frida belongs to no server and has accepted nothing: she shows the acceptance screen, and after it the first-run screen.
  ('00000000-0000-4000-8000-0000000000a7', 'mock-frida',  'frida@localhost.local',  'Frida',    now() - interval '1 day',   NULL, NULL);

INSERT INTO "Server" (id, name, "inviteCode", "isRestricted", "ownerId", "createdAt") VALUES
  ('00000000-0000-4000-8000-0000000000c1', 'Design Review',  'Hq3ZpL9xWd', false, '00000000-0000-4000-8000-0000000000a2', now() - interval '25 days'),
  ('00000000-0000-4000-8000-0000000000c2', 'Weekend Hikers', 'Tn7KbR2mVs', false, '00000000-0000-4000-8000-0000000000a3', now() - interval '20 days'),
  ('00000000-0000-4000-8000-0000000000c3', 'Backend Guild',  'Yc5JfA8uQe', true,  '00000000-0000-4000-8000-0000000000a1', now() - interval '12 days');

INSERT INTO "Member" (id, role, "userId", "serverId", "createdAt") VALUES
  -- Design Review
  ('00000000-0000-4000-8000-00000000b101', 'OWNER',     '00000000-0000-4000-8000-0000000000a2', '00000000-0000-4000-8000-0000000000c1', now() - interval '25 days'),
  ('00000000-0000-4000-8000-00000000b102', 'MODERATOR', '00000000-0000-4000-8000-0000000000a1', '00000000-0000-4000-8000-0000000000c1', now() - interval '24 days'),
  ('00000000-0000-4000-8000-00000000b103', 'GUEST',     '00000000-0000-4000-8000-0000000000a3', '00000000-0000-4000-8000-0000000000c1', now() - interval '22 days'),
  ('00000000-0000-4000-8000-00000000b104', 'GUEST',     '00000000-0000-4000-8000-0000000000a4', '00000000-0000-4000-8000-0000000000c1', now() - interval '20 days'),
  -- Weekend Hikers
  ('00000000-0000-4000-8000-00000000b201', 'OWNER',     '00000000-0000-4000-8000-0000000000a3', '00000000-0000-4000-8000-0000000000c2', now() - interval '20 days'),
  ('00000000-0000-4000-8000-00000000b202', 'MODERATOR', '00000000-0000-4000-8000-0000000000a5', '00000000-0000-4000-8000-0000000000c2', now() - interval '13 days'),
  ('00000000-0000-4000-8000-00000000b203', 'GUEST',     '00000000-0000-4000-8000-0000000000a1', '00000000-0000-4000-8000-0000000000c2', now() - interval '12 days'),
  ('00000000-0000-4000-8000-00000000b204', 'GUEST',     '00000000-0000-4000-8000-0000000000a6', '00000000-0000-4000-8000-0000000000c2', now() - interval '8 days'),
  ('00000000-0000-4000-8000-00000000b205', 'GUEST',     '00000000-0000-4000-8000-0000000000a2', '00000000-0000-4000-8000-0000000000c2', now() - interval '7 days'),
  -- Backend Guild (restricted: guests read, owner and moderators post)
  ('00000000-0000-4000-8000-00000000b301', 'OWNER',     '00000000-0000-4000-8000-0000000000a1', '00000000-0000-4000-8000-0000000000c3', now() - interval '12 days'),
  ('00000000-0000-4000-8000-00000000b302', 'MODERATOR', '00000000-0000-4000-8000-0000000000a4', '00000000-0000-4000-8000-0000000000c3', now() - interval '11 days'),
  ('00000000-0000-4000-8000-00000000b303', 'GUEST',     '00000000-0000-4000-8000-0000000000a5', '00000000-0000-4000-8000-0000000000c3', now() - interval '10 days');

-- Channels. Each server's first channel is general, the one the migration gives every server. The others are what an owner would add.
INSERT INTO "Channel" (id, name, position, "serverId", "createdAt") VALUES
  -- Design Review
  ('00000000-0000-4000-8000-00000000e101', 'general',  0, '00000000-0000-4000-8000-0000000000c1', now() - interval '25 days'),
  ('00000000-0000-4000-8000-00000000e102', 'critique', 1, '00000000-0000-4000-8000-0000000000c1', now() - interval '18 days'),
  ('00000000-0000-4000-8000-00000000e103', 'assets',   2, '00000000-0000-4000-8000-0000000000c1', now() - interval '10 days'),
  -- Weekend Hikers
  ('00000000-0000-4000-8000-00000000e201', 'general',  0, '00000000-0000-4000-8000-0000000000c2', now() - interval '20 days'),
  ('00000000-0000-4000-8000-00000000e202', 'routes',   1, '00000000-0000-4000-8000-0000000000c2', now() - interval '15 days'),
  ('00000000-0000-4000-8000-00000000e203', 'gear',     2, '00000000-0000-4000-8000-0000000000c2', now() - interval '9 days'),
  -- Backend Guild
  ('00000000-0000-4000-8000-00000000e301', 'general',  0, '00000000-0000-4000-8000-0000000000c3', now() - interval '12 days'),
  ('00000000-0000-4000-8000-00000000e302', 'deploys',  1, '00000000-0000-4000-8000-0000000000c3', now() - interval '8 days');

-- Conversations: Dev User with Alice and with Bob (the pair is stored with the smaller id first). Alice and Bob have none yet:
-- they share Design Review, so either can open one from its member list.
INSERT INTO "Conversation" (id, "userOneId", "userTwoId", "createdAt") VALUES
  ('00000000-0000-4000-8000-00000000d101', '00000000-0000-4000-8000-0000000000a1', '00000000-0000-4000-8000-0000000000a2', now() - interval '1 day 12 hours'),
  ('00000000-0000-4000-8000-00000000d102', '00000000-0000-4000-8000-0000000000a1', '00000000-0000-4000-8000-0000000000a3', now() - interval '2 days');

-- What the servers and channels say about themselves: a description for two of the servers (the third has none, to show
-- the list without one) and a topic for some channels. Pictures are files and are not seeded: everyone starts with the
-- letter, and a picture is set from Settings (a person) or the server's settings (an owner).
UPDATE "Server" SET description = 'Where the team shares work in progress and gives honest, kind feedback before anything ships.'
  WHERE id = '00000000-0000-4000-8000-0000000000c1';
UPDATE "Server" SET description = 'Day hikes and weekend trips. Routes, gear and who is driving.'
  WHERE id = '00000000-0000-4000-8000-0000000000c2';
UPDATE "Channel" SET topic = 'Post a draft, say what you want looked at'
  WHERE id = '00000000-0000-4000-8000-00000000e102';
UPDATE "Channel" SET topic = 'Trails, distances and conditions this season'
  WHERE id = '00000000-0000-4000-8000-00000000e202';
UPDATE "Channel" SET topic = 'Releases and rollbacks only. Discuss in general.'
  WHERE id = '00000000-0000-4000-8000-00000000e302';
