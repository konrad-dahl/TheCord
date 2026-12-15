-- Invented data for the preview verb (preview start thecord): the demo users, three servers with their
-- members, channels and messages, and two direct-message threads. Nothing here is real.
--
-- The users match the demo login (src/lib/auth-mode.ts, DEMO_USERS): the email is <name>@localhost.local and the
-- azureId is mock-<name>, so the demo_user cookie finds these rows. Every timestamp is relative to the moment the
-- seed runs, so the chat always looks recent.

-- termsVersion and termsAcceptedAt: the terms gate (src/lib/terms.ts, TERMS_VERSION). Everyone has accepted the current
-- version (2026-12-14) except two, who see the acceptance screen when picked: Eun accepted an older version (2026-12-01,
-- the terms have changed since), Frida is a new account that has accepted nothing.
INSERT INTO "User" (id, "azureId", email, name, "createdAt", "termsVersion", "termsAcceptedAt") VALUES
  ('00000000-0000-4000-8000-0000000000a1', 'mock-dev',    'dev@localhost.local',    'Dev User', now() - interval '30 days', '2026-12-14', now() - interval '29 days'),
  ('00000000-0000-4000-8000-0000000000a2', 'mock-alice',  'alice@localhost.local',  'Alice',    now() - interval '28 days', '2026-12-14', now() - interval '28 days'),
  ('00000000-0000-4000-8000-0000000000a3', 'mock-bob',    'bob@localhost.local',    'Bob',      now() - interval '27 days', '2026-12-14', now() - interval '27 days'),
  ('00000000-0000-4000-8000-0000000000a4', 'mock-carla',  'carla@localhost.local',  'Carla',    now() - interval '21 days', '2026-12-14', now() - interval '21 days'),
  ('00000000-0000-4000-8000-0000000000a5', 'mock-dmitri', 'dmitri@localhost.local', 'Dmitri',   now() - interval '14 days', '2026-12-14', now() - interval '14 days'),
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

-- Channels. Each server's first channel is general, the one the migration gives every server; it holds the messages
-- the servers had before channels existed. The others are what an owner would add.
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

-- Design Review (c1), general
INSERT INTO "Message" (id, "clientId", content, "sentAt", sequence, "memberId", "serverId", "channelId") VALUES
  (gen_random_uuid(), 'seed-dr-01', 'Welcome to Design Review. Drop work in progress here, we critique on Thursdays.', now() - interval '3 days 2 hours', 1, '00000000-0000-4000-8000-00000000b101', '00000000-0000-4000-8000-0000000000c1', '00000000-0000-4000-8000-00000000e101'),
  (gen_random_uuid(), 'seed-dr-02', 'First one up: the new onboarding flow. Three screens, no skipping.', now() - interval '3 days 1 hour 50 minutes', 2, '00000000-0000-4000-8000-00000000b103', '00000000-0000-4000-8000-0000000000c1', '00000000-0000-4000-8000-00000000e101'),
  (gen_random_uuid(), 'seed-dr-03', 'Screen two has too much going on. Can the permissions ask wait until the user needs it?', now() - interval '3 days 1 hour 30 minutes', 3, '00000000-0000-4000-8000-00000000b104', '00000000-0000-4000-8000-0000000000c1', '00000000-0000-4000-8000-00000000e101'),
  (gen_random_uuid(), 'seed-dr-04', 'Agree with Carla. Ask for notifications after the first saved item.', now() - interval '3 days 1 hour 10 minutes', 4, '00000000-0000-4000-8000-00000000b102', '00000000-0000-4000-8000-0000000000c1', '00000000-0000-4000-8000-00000000e101'),
  (gen_random_uuid(), 'seed-dr-05', 'Good call, moving it. I am also swapping the stock illustration for something less beige.', now() - interval '3 days', 5, '00000000-0000-4000-8000-00000000b103', '00000000-0000-4000-8000-0000000000c1', '00000000-0000-4000-8000-00000000e101'),
  (gen_random_uuid(), 'seed-dr-06', 'Thursday critique is at 15:00, same call link as last week.', now() - interval '2 days 20 hours', 6, '00000000-0000-4000-8000-00000000b101', '00000000-0000-4000-8000-0000000000c1', '00000000-0000-4000-8000-00000000e101'),
  (gen_random_uuid(), 'seed-dr-07', 'Posting my icon set tonight. Be harsh about the stroke weights.', now() - interval '2 days 6 hours', 7, '00000000-0000-4000-8000-00000000b104', '00000000-0000-4000-8000-0000000000c1', '00000000-0000-4000-8000-00000000e101'),
  (gen_random_uuid(), 'seed-dr-08', 'Stroke weights are consistent at 1.5. The rounded caps on the settings icon look off next to the rest.', now() - interval '2 days 4 hours', 8, '00000000-0000-4000-8000-00000000b102', '00000000-0000-4000-8000-0000000000c1', '00000000-0000-4000-8000-00000000e101'),
  (gen_random_uuid(), 'seed-dr-09', 'Noted, flat caps everywhere then.', now() - interval '2 days 3 hours 40 minutes', 9, '00000000-0000-4000-8000-00000000b104', '00000000-0000-4000-8000-0000000000c1', '00000000-0000-4000-8000-00000000e101'),
  (gen_random_uuid(), 'seed-dr-10', 'Does anyone have the brand palette as a shared library? Mine is out of date.', now() - interval '1 day 8 hours', 10, '00000000-0000-4000-8000-00000000b103', '00000000-0000-4000-8000-0000000000c1', '00000000-0000-4000-8000-00000000e101'),
  (gen_random_uuid(), 'seed-dr-11', 'Pinned it in the files tab. It is the version from this week.', now() - interval '1 day 7 hours 30 minutes', 11, '00000000-0000-4000-8000-00000000b101', '00000000-0000-4000-8000-0000000000c1', '00000000-0000-4000-8000-00000000e101'),
  (gen_random_uuid(), 'seed-dr-12', 'Dark mode check on the onboarding: the secondary button has a contrast of 3.8 to 1, it needs 4.5.', now() - interval '5 hours', 12, '00000000-0000-4000-8000-00000000b102', '00000000-0000-4000-8000-0000000000c1', '00000000-0000-4000-8000-00000000e101'),
  (gen_random_uuid(), 'seed-dr-13', 'On it. Thanks for actually measuring.', now() - interval '4 hours 40 minutes', 13, '00000000-0000-4000-8000-00000000b103', '00000000-0000-4000-8000-0000000000c1', '00000000-0000-4000-8000-00000000e101'),
  (gen_random_uuid(), 'seed-dr-14', 'Ship list for Friday: onboarding, icon set, dark mode fixes. Anything else?', now() - interval '40 minutes', 14, '00000000-0000-4000-8000-00000000b101', '00000000-0000-4000-8000-0000000000c1', '00000000-0000-4000-8000-00000000e101');

-- Weekend Hikers (c2), general
INSERT INTO "Message" (id, "clientId", content, "sentAt", sequence, "memberId", "serverId", "channelId") VALUES
  (gen_random_uuid(), 'seed-wh-01', 'Sunday plan: the ridge loop, about 14 km, leaving at 08:30 from the north car park.', now() - interval '2 days 9 hours', 1, '00000000-0000-4000-8000-00000000b201', '00000000-0000-4000-8000-0000000000c2', '00000000-0000-4000-8000-00000000e201'),
  (gen_random_uuid(), 'seed-wh-02', 'I am in. Is the stream crossing passable after the rain?', now() - interval '2 days 8 hours 40 minutes', 2, '00000000-0000-4000-8000-00000000b204', '00000000-0000-4000-8000-0000000000c2', '00000000-0000-4000-8000-00000000e201'),
  (gen_random_uuid(), 'seed-wh-03', 'Checked this morning, knee deep at worst. Bring sandals or accept wet boots.', now() - interval '2 days 7 hours', 3, '00000000-0000-4000-8000-00000000b202', '00000000-0000-4000-8000-0000000000c2', '00000000-0000-4000-8000-00000000e201'),
  (gen_random_uuid(), 'seed-wh-04', 'Wet boots it is. Can someone bring a stove? I will bring the coffee.', now() - interval '2 days 5 hours', 4, '00000000-0000-4000-8000-00000000b205', '00000000-0000-4000-8000-0000000000c2', '00000000-0000-4000-8000-00000000e201'),
  (gen_random_uuid(), 'seed-wh-05', 'I have a small stove and one pot. Count me in.', now() - interval '2 days 4 hours 30 minutes', 5, '00000000-0000-4000-8000-00000000b203', '00000000-0000-4000-8000-0000000000c2', '00000000-0000-4000-8000-00000000e201'),
  (gen_random_uuid(), 'seed-wh-06', 'Great, that makes five of us. The forecast says dry until 15:00.', now() - interval '1 day 22 hours', 6, '00000000-0000-4000-8000-00000000b201', '00000000-0000-4000-8000-0000000000c2', '00000000-0000-4000-8000-00000000e201'),
  (gen_random_uuid(), 'seed-wh-07', 'Sharing the route file now. The contour lines are steeper than I expected after the second hut.', now() - interval '1 day 10 hours', 7, '00000000-0000-4000-8000-00000000b204', '00000000-0000-4000-8000-0000000000c2', '00000000-0000-4000-8000-00000000e201'),
  (gen_random_uuid(), 'seed-wh-08', 'That is the good part. Lunch at the second hut, with the view over the lake.', now() - interval '1 day 9 hours', 8, '00000000-0000-4000-8000-00000000b202', '00000000-0000-4000-8000-0000000000c2', '00000000-0000-4000-8000-00000000e201'),
  (gen_random_uuid(), 'seed-wh-09', 'Reminder: pack water for the climb, there is no tap before the hut.', now() - interval '3 hours', 9, '00000000-0000-4000-8000-00000000b205', '00000000-0000-4000-8000-0000000000c2', '00000000-0000-4000-8000-00000000e201'),
  (gen_random_uuid(), 'seed-wh-10', '08:30 sharp. Meet at the board with the map.', now() - interval '20 minutes', 10, '00000000-0000-4000-8000-00000000b201', '00000000-0000-4000-8000-0000000000c2', '00000000-0000-4000-8000-00000000e201');

-- Backend Guild (c3), general
INSERT INTO "Message" (id, "clientId", content, "sentAt", sequence, "memberId", "serverId", "channelId") VALUES
  (gen_random_uuid(), 'seed-bg-01', 'Restricted server for the invite-only crowd. Keep it technical.', now() - interval '6 days', 1, '00000000-0000-4000-8000-00000000b301', '00000000-0000-4000-8000-0000000000c3', '00000000-0000-4000-8000-00000000e301'),
  (gen_random_uuid(), 'seed-bg-02', 'Proposal: retries with jittered backoff on the queue consumer, capped at five attempts.', now() - interval '5 days 20 hours', 2, '00000000-0000-4000-8000-00000000b302', '00000000-0000-4000-8000-0000000000c3', '00000000-0000-4000-8000-00000000e301'),
  (gen_random_uuid(), 'seed-bg-03', 'Fine by me. Do we log each attempt or only the final failure?', now() - interval '5 days 19 hours', 3, '00000000-0000-4000-8000-00000000b303', '00000000-0000-4000-8000-0000000000c3', '00000000-0000-4000-8000-00000000e301'),
  (gen_random_uuid(), 'seed-bg-04', 'Each attempt at debug level, the final failure at error with the payload id.', now() - interval '5 days 18 hours', 4, '00000000-0000-4000-8000-00000000b301', '00000000-0000-4000-8000-0000000000c3', '00000000-0000-4000-8000-00000000e301'),
  (gen_random_uuid(), 'seed-bg-05', 'Adding a dead-letter table too. Failed messages stay inspectable for 14 days.', now() - interval '5 days 17 hours', 5, '00000000-0000-4000-8000-00000000b302', '00000000-0000-4000-8000-0000000000c3', '00000000-0000-4000-8000-00000000e301'),
  (gen_random_uuid(), 'seed-bg-06', 'Then I will write the replay command next week.', now() - interval '5 days 16 hours', 6, '00000000-0000-4000-8000-00000000b303', '00000000-0000-4000-8000-0000000000c3', '00000000-0000-4000-8000-00000000e301');

-- The other channels. The sequence counts per channel, so each starts at 1.
INSERT INTO "Message" (id, "clientId", content, "sentAt", sequence, "memberId", "serverId", "channelId") VALUES
  -- Design Review, critique
  (gen_random_uuid(), 'seed-dr-crit-01', 'Thursday critique starts here: one thread per piece, newest on top.', now() - interval '4 hours 20 minutes', 1, '00000000-0000-4000-8000-00000000b101', '00000000-0000-4000-8000-0000000000c1', '00000000-0000-4000-8000-00000000e102'),
  (gen_random_uuid(), 'seed-dr-crit-02', 'Onboarding flow v3 is up. Question for the room: does the progress bar help or just add noise?', now() - interval '4 hours 5 minutes', 2, '00000000-0000-4000-8000-00000000b103', '00000000-0000-4000-8000-0000000000c1', '00000000-0000-4000-8000-00000000e102'),
  (gen_random_uuid(), 'seed-dr-crit-03', 'It helps on screen one and gets in the way on screen three. Drop it after the first step.', now() - interval '3 hours 50 minutes', 3, '00000000-0000-4000-8000-00000000b102', '00000000-0000-4000-8000-0000000000c1', '00000000-0000-4000-8000-00000000e102'),
  (gen_random_uuid(), 'seed-dr-crit-04', 'Agreed. I will cut it and post v4 tomorrow.', now() - interval '3 hours 30 minutes', 4, '00000000-0000-4000-8000-00000000b103', '00000000-0000-4000-8000-0000000000c1', '00000000-0000-4000-8000-00000000e102'),
  -- Design Review, assets
  (gen_random_uuid(), 'seed-dr-assets-01', 'Brand palette and the icon set live in this channel. Please keep chatter in general.', now() - interval '1 day 2 hours', 1, '00000000-0000-4000-8000-00000000b101', '00000000-0000-4000-8000-0000000000c1', '00000000-0000-4000-8000-00000000e103'),
  (gen_random_uuid(), 'seed-dr-assets-02', 'Icon set v2 exported as SVG, 24 px grid, 1.5 stroke.', now() - interval '1 day 1 hour', 2, '00000000-0000-4000-8000-00000000b104', '00000000-0000-4000-8000-0000000000c1', '00000000-0000-4000-8000-00000000e103'),
  (gen_random_uuid(), 'seed-dr-assets-03', 'Palette file updated with the darker secondary button colour.', now() - interval '6 hours', 3, '00000000-0000-4000-8000-00000000b102', '00000000-0000-4000-8000-0000000000c1', '00000000-0000-4000-8000-00000000e103'),
  -- Weekend Hikers, routes
  (gen_random_uuid(), 'seed-wh-routes-01', 'Route ideas for the next three weekends go here, with distance and climb.', now() - interval '5 days', 1, '00000000-0000-4000-8000-00000000b201', '00000000-0000-4000-8000-0000000000c2', '00000000-0000-4000-8000-00000000e202'),
  (gen_random_uuid(), 'seed-wh-routes-02', 'Lake circuit: 11 km, 300 m up, easy path the whole way.', now() - interval '4 days 20 hours', 2, '00000000-0000-4000-8000-00000000b202', '00000000-0000-4000-8000-0000000000c2', '00000000-0000-4000-8000-00000000e202'),
  (gen_random_uuid(), 'seed-wh-routes-03', 'North ridge: 18 km, 900 m up, one scramble near the top. Only with dry rock.', now() - interval '4 days 18 hours', 3, '00000000-0000-4000-8000-00000000b204', '00000000-0000-4000-8000-0000000000c2', '00000000-0000-4000-8000-00000000e202'),
  -- Weekend Hikers, gear
  (gen_random_uuid(), 'seed-wh-gear-01', 'Gear talk: boots, stoves, anything you would buy again or never again.', now() - interval '3 days', 1, '00000000-0000-4000-8000-00000000b201', '00000000-0000-4000-8000-0000000000c2', '00000000-0000-4000-8000-00000000e203'),
  (gen_random_uuid(), 'seed-wh-gear-02', 'My two-year-old boots leak at the toe. Looking for something with a wider fit.', now() - interval '2 days 22 hours', 2, '00000000-0000-4000-8000-00000000b205', '00000000-0000-4000-8000-0000000000c2', '00000000-0000-4000-8000-00000000e203'),
  (gen_random_uuid(), 'seed-wh-gear-03', 'Try them on in the afternoon, when your feet have swelled a little. It saved me a size.', now() - interval '2 days 21 hours', 3, '00000000-0000-4000-8000-00000000b202', '00000000-0000-4000-8000-0000000000c2', '00000000-0000-4000-8000-00000000e203'),
  -- Backend Guild, deploys
  (gen_random_uuid(), 'seed-bg-deploys-01', 'Deploy notes: what shipped, what was rolled back, and why.', now() - interval '3 days', 1, '00000000-0000-4000-8000-00000000b301', '00000000-0000-4000-8000-0000000000c3', '00000000-0000-4000-8000-00000000e302'),
  (gen_random_uuid(), 'seed-bg-deploys-02', 'Tuesday: queue consumer with jittered backoff shipped. No alerts overnight.', now() - interval '2 days 20 hours', 2, '00000000-0000-4000-8000-00000000b302', '00000000-0000-4000-8000-0000000000c3', '00000000-0000-4000-8000-00000000e302'),
  (gen_random_uuid(), 'seed-bg-deploys-03', 'Dead-letter table is live. Retention is 14 days, as agreed.', now() - interval '1 day 5 hours', 3, '00000000-0000-4000-8000-00000000b301', '00000000-0000-4000-8000-0000000000c3', '00000000-0000-4000-8000-00000000e302');

-- Swedish messages for the search (å, ä and ö), in the routes and gear channels of Weekend Hikers, and one whose author's
-- account was deleted (no member), which the search lists as Deleted user.
INSERT INTO "Message" (id, "clientId", content, "sentAt", sequence, "memberId", "serverId", "channelId") VALUES
  (gen_random_uuid(), 'seed-wh-sv-01', 'Östra leden är stängd vid bron, vi tar västra över åsen idag.', now() - interval '1 day 6 hours', 4, '00000000-0000-4000-8000-00000000b201', '00000000-0000-4000-8000-0000000000c2', '00000000-0000-4000-8000-00000000e202'),
  (gen_random_uuid(), 'seed-wh-sv-02', 'Kul! Jag tar med termos och smörgåsar, <@00000000-0000-4000-8000-0000000000a3> fixar kartan.', now() - interval '1 day 5 hours', 5, '00000000-0000-4000-8000-00000000b205', '00000000-0000-4000-8000-0000000000c2', '00000000-0000-4000-8000-00000000e202'),
  (gen_random_uuid(), 'seed-wh-sv-03', 'Vandringsskor i storlek 43 säljes, använda två gånger. Fråga mig om ni är nyfikna.', now() - interval '20 hours', 4, '00000000-0000-4000-8000-00000000b202', '00000000-0000-4000-8000-0000000000c2', '00000000-0000-4000-8000-00000000e203'),
  (gen_random_uuid(), 'seed-wh-sv-04', 'The stove I borrowed works well. Thanks to whoever lent it, I forgot to say.', now() - interval '12 hours', 5, NULL, '00000000-0000-4000-8000-0000000000c2', '00000000-0000-4000-8000-00000000e203');

-- Replies, reactions, formatting and an edit, on top of the messages above. Replies point at a message of the same channel
-- by its client id; a few messages carry bold, italic, code and a link; one message was edited. The reactions are
-- (message, person, emoji): Alice, Bob and Carla in Design Review, and Dev User in the restricted Backend Guild.
UPDATE "Message" SET "replyToId" = (SELECT id FROM "Message" WHERE "clientId" = 'seed-dr-02') WHERE "clientId" = 'seed-dr-03';
UPDATE "Message" SET "replyToId" = (SELECT id FROM "Message" WHERE "clientId" = 'seed-dr-03') WHERE "clientId" = 'seed-dr-04';
UPDATE "Message" SET "replyToId" = (SELECT id FROM "Message" WHERE "clientId" = 'seed-wh-02') WHERE "clientId" = 'seed-wh-03';
UPDATE "Message" SET "replyToId" = (SELECT id FROM "Message" WHERE "clientId" = 'seed-bg-03') WHERE "clientId" = 'seed-bg-04';

UPDATE "Message" SET content = 'Posting my **icon set** tonight. Be harsh about the *stroke weights*, the grid is in `icons/24px.svg`.'
  WHERE "clientId" = 'seed-dr-07';
UPDATE "Message" SET content = 'Each attempt at *debug* level, the final failure at **error** with the payload id:
```
log.debug("attempt", { id, attempt });
log.error("failed", { id });
```'
  WHERE "clientId" = 'seed-bg-04';
UPDATE "Message" SET content = 'Pinned it in the files tab. It is the version from this week: https://example.com/brand-palette'
  WHERE "clientId" = 'seed-dr-11';
UPDATE "Message" SET content = 'Noted, flat caps everywhere then.', "editedAt" = now() - interval '2 days 3 hours'
  WHERE "clientId" = 'seed-dr-09';

INSERT INTO "Reaction" (id, "messageId", "userId", emoji) VALUES
  (gen_random_uuid(), (SELECT id FROM "Message" WHERE "clientId" = 'seed-dr-04'), '00000000-0000-4000-8000-0000000000a2', '👍'),
  (gen_random_uuid(), (SELECT id FROM "Message" WHERE "clientId" = 'seed-dr-04'), '00000000-0000-4000-8000-0000000000a3', '👍'),
  (gen_random_uuid(), (SELECT id FROM "Message" WHERE "clientId" = 'seed-dr-04'), '00000000-0000-4000-8000-0000000000a4', '🎉'),
  (gen_random_uuid(), (SELECT id FROM "Message" WHERE "clientId" = 'seed-dr-11'), '00000000-0000-4000-8000-0000000000a3', '🙏'),
  (gen_random_uuid(), (SELECT id FROM "Message" WHERE "clientId" = 'seed-wh-04'), '00000000-0000-4000-8000-0000000000a1', '☕'),
  (gen_random_uuid(), (SELECT id FROM "Message" WHERE "clientId" = 'seed-bg-05'), '00000000-0000-4000-8000-0000000000a1', '✅');

-- Direct messages: Dev User with Alice and with Bob (the pair is stored with the smaller id first). Dev User has read
-- the thread with Bob and everything but Alice's last message in the thread with Alice, so the thread with Alice shows
-- as unread. Alice and Bob have no thread yet: they share Design Review, so either can open one from its member list.
INSERT INTO "Conversation" (id, "userOneId", "userTwoId", "createdAt") VALUES
  ('00000000-0000-4000-8000-00000000d101', '00000000-0000-4000-8000-0000000000a1', '00000000-0000-4000-8000-0000000000a2', now() - interval '1 day 12 hours'),
  ('00000000-0000-4000-8000-00000000d102', '00000000-0000-4000-8000-0000000000a1', '00000000-0000-4000-8000-0000000000a3', now() - interval '2 days');

INSERT INTO "DirectMessage" (id, "clientId", content, "authorId", "conversationId", "sentAt", sequence, "createdAt") VALUES
  (gen_random_uuid(), 'seed-dm-01', 'Did you get a chance to look at the stroke weights?', '00000000-0000-4000-8000-0000000000a2', '00000000-0000-4000-8000-00000000d101', now() - interval '1 day 12 hours', 1, now() - interval '1 day 12 hours'),
  (gen_random_uuid(), 'seed-dm-02', 'Yes, I left notes in Design Review. **Flat caps** look better.', '00000000-0000-4000-8000-0000000000a1', '00000000-0000-4000-8000-00000000d101', now() - interval '1 day 11 hours', 1, now() - interval '1 day 11 hours'),
  (gen_random_uuid(), 'seed-dm-03', 'Perfect, thanks. See you Thursday.', '00000000-0000-4000-8000-0000000000a2', '00000000-0000-4000-8000-00000000d101', now() - interval '1 day 10 hours', 2, now() - interval '1 day 10 hours'),
  (gen_random_uuid(), 'seed-dm-04', 'Can I borrow your stove on Sunday?', '00000000-0000-4000-8000-0000000000a3', '00000000-0000-4000-8000-00000000d102', now() - interval '2 days', 1, now() - interval '2 days'),
  (gen_random_uuid(), 'seed-dm-05', 'Already packed.', '00000000-0000-4000-8000-0000000000a1', '00000000-0000-4000-8000-00000000d102', now() - interval '1 day 23 hours', 1, now() - interval '1 day 23 hours');

INSERT INTO "ConversationRead" (id, "conversationId", "userId", "lastReadAt", "updatedAt") VALUES
  (gen_random_uuid(), '00000000-0000-4000-8000-00000000d101', '00000000-0000-4000-8000-0000000000a1', now() - interval '1 day 11 hours', now()),
  (gen_random_uuid(), '00000000-0000-4000-8000-00000000d102', '00000000-0000-4000-8000-0000000000a1', now() - interval '1 day 23 hours', now());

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
