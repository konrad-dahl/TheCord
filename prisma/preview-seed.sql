-- Invented data for the preview verb (preview start thecord): the demo users, three servers with their
-- members and messages, and two direct-message threads. Nothing here is real.
--
-- The users match the demo login (src/lib/auth-mode.ts, DEMO_USERS): the email is <name>@localhost.local and the
-- azureId is mock-<name>, so the demo_user cookie finds these rows. Every timestamp is relative to the moment the
-- seed runs, so the chat always looks recent.

INSERT INTO "User" (id, "azureId", email, name, "createdAt") VALUES
  ('00000000-0000-4000-8000-0000000000a1', 'mock-dev',    'dev@localhost.local',    'Dev User', now() - interval '30 days'),
  ('00000000-0000-4000-8000-0000000000a2', 'mock-alice',  'alice@localhost.local',  'Alice',    now() - interval '28 days'),
  ('00000000-0000-4000-8000-0000000000a3', 'mock-bob',    'bob@localhost.local',    'Bob',      now() - interval '27 days'),
  ('00000000-0000-4000-8000-0000000000a4', 'mock-carla',  'carla@localhost.local',  'Carla',    now() - interval '21 days'),
  ('00000000-0000-4000-8000-0000000000a5', 'mock-dmitri', 'dmitri@localhost.local', 'Dmitri',   now() - interval '14 days'),
  ('00000000-0000-4000-8000-0000000000a6', 'mock-eun',    'eun@localhost.local',    'Eun',      now() - interval '9 days'),
  -- Frida belongs to no server: she shows the first-run screen.
  ('00000000-0000-4000-8000-0000000000a7', 'mock-frida',  'frida@localhost.local',  'Frida',    now() - interval '1 day');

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

-- Design Review (c1)
INSERT INTO "Message" (id, "clientId", content, "sentAt", sequence, "memberId", "serverId") VALUES
  (gen_random_uuid(), 'seed-dr-01', 'Welcome to Design Review. Drop work in progress here, we critique on Thursdays.', now() - interval '3 days 2 hours', 1, '00000000-0000-4000-8000-00000000b101', '00000000-0000-4000-8000-0000000000c1'),
  (gen_random_uuid(), 'seed-dr-02', 'First one up: the new onboarding flow. Three screens, no skipping.', now() - interval '3 days 1 hour 50 minutes', 2, '00000000-0000-4000-8000-00000000b103', '00000000-0000-4000-8000-0000000000c1'),
  (gen_random_uuid(), 'seed-dr-03', 'Screen two has too much going on. Can the permissions ask wait until the user needs it?', now() - interval '3 days 1 hour 30 minutes', 3, '00000000-0000-4000-8000-00000000b104', '00000000-0000-4000-8000-0000000000c1'),
  (gen_random_uuid(), 'seed-dr-04', 'Agree with Carla. Ask for notifications after the first saved item, not before.', now() - interval '3 days 1 hour 10 minutes', 4, '00000000-0000-4000-8000-00000000b102', '00000000-0000-4000-8000-0000000000c1'),
  (gen_random_uuid(), 'seed-dr-05', 'Good call, moving it. I am also swapping the stock illustration for something less beige.', now() - interval '3 days', 5, '00000000-0000-4000-8000-00000000b103', '00000000-0000-4000-8000-0000000000c1'),
  (gen_random_uuid(), 'seed-dr-06', 'Thursday critique is at 15:00, same call link as last week.', now() - interval '2 days 20 hours', 6, '00000000-0000-4000-8000-00000000b101', '00000000-0000-4000-8000-0000000000c1'),
  (gen_random_uuid(), 'seed-dr-07', 'Posting my icon set tonight. Be harsh about the stroke weights.', now() - interval '2 days 6 hours', 7, '00000000-0000-4000-8000-00000000b104', '00000000-0000-4000-8000-0000000000c1'),
  (gen_random_uuid(), 'seed-dr-08', 'Stroke weights are consistent at 1.5. The rounded caps on the settings icon look off next to the rest.', now() - interval '2 days 4 hours', 8, '00000000-0000-4000-8000-00000000b102', '00000000-0000-4000-8000-0000000000c1'),
  (gen_random_uuid(), 'seed-dr-09', 'Noted, flat caps everywhere then.', now() - interval '2 days 3 hours 40 minutes', 9, '00000000-0000-4000-8000-00000000b104', '00000000-0000-4000-8000-0000000000c1'),
  (gen_random_uuid(), 'seed-dr-10', 'Does anyone have the brand palette as a shared library? Mine is out of date.', now() - interval '1 day 8 hours', 10, '00000000-0000-4000-8000-00000000b103', '00000000-0000-4000-8000-0000000000c1'),
  (gen_random_uuid(), 'seed-dr-11', 'Pinned it in the files tab. It is the version from this week.', now() - interval '1 day 7 hours 30 minutes', 11, '00000000-0000-4000-8000-00000000b101', '00000000-0000-4000-8000-0000000000c1'),
  (gen_random_uuid(), 'seed-dr-12', 'Dark mode check on the onboarding: the secondary button has a contrast of 3.8 to 1, it needs 4.5.', now() - interval '5 hours', 12, '00000000-0000-4000-8000-00000000b102', '00000000-0000-4000-8000-0000000000c1'),
  (gen_random_uuid(), 'seed-dr-13', 'On it. Thanks for actually measuring.', now() - interval '4 hours 40 minutes', 13, '00000000-0000-4000-8000-00000000b103', '00000000-0000-4000-8000-0000000000c1'),
  (gen_random_uuid(), 'seed-dr-14', 'Ship list for Friday: onboarding, icon set, dark mode fixes. Anything else?', now() - interval '40 minutes', 14, '00000000-0000-4000-8000-00000000b101', '00000000-0000-4000-8000-0000000000c1');

-- Weekend Hikers (c2)
INSERT INTO "Message" (id, "clientId", content, "sentAt", sequence, "memberId", "serverId") VALUES
  (gen_random_uuid(), 'seed-wh-01', 'Sunday plan: the ridge loop, about 14 km, leaving at 08:30 from the north car park.', now() - interval '2 days 9 hours', 1, '00000000-0000-4000-8000-00000000b201', '00000000-0000-4000-8000-0000000000c2'),
  (gen_random_uuid(), 'seed-wh-02', 'I am in. Is the stream crossing passable after the rain?', now() - interval '2 days 8 hours 40 minutes', 2, '00000000-0000-4000-8000-00000000b204', '00000000-0000-4000-8000-0000000000c2'),
  (gen_random_uuid(), 'seed-wh-03', 'Checked this morning, knee deep at worst. Bring sandals or accept wet boots.', now() - interval '2 days 7 hours', 3, '00000000-0000-4000-8000-00000000b202', '00000000-0000-4000-8000-0000000000c2'),
  (gen_random_uuid(), 'seed-wh-04', 'Wet boots it is. Can someone bring a stove? I will bring the coffee.', now() - interval '2 days 5 hours', 4, '00000000-0000-4000-8000-00000000b205', '00000000-0000-4000-8000-0000000000c2'),
  (gen_random_uuid(), 'seed-wh-05', 'I have a small stove and one pot. Count me in.', now() - interval '2 days 4 hours 30 minutes', 5, '00000000-0000-4000-8000-00000000b203', '00000000-0000-4000-8000-0000000000c2'),
  (gen_random_uuid(), 'seed-wh-06', 'Great, that makes five of us. The forecast says dry until 15:00.', now() - interval '1 day 22 hours', 6, '00000000-0000-4000-8000-00000000b201', '00000000-0000-4000-8000-0000000000c2'),
  (gen_random_uuid(), 'seed-wh-07', 'Sharing the route file now. The contour lines are steeper than I expected after the second hut.', now() - interval '1 day 10 hours', 7, '00000000-0000-4000-8000-00000000b204', '00000000-0000-4000-8000-0000000000c2'),
  (gen_random_uuid(), 'seed-wh-08', 'That is the good part. Lunch at the second hut, with the view over the lake.', now() - interval '1 day 9 hours', 8, '00000000-0000-4000-8000-00000000b202', '00000000-0000-4000-8000-0000000000c2'),
  (gen_random_uuid(), 'seed-wh-09', 'Reminder: pack water for the climb, there is no tap before the hut.', now() - interval '3 hours', 9, '00000000-0000-4000-8000-00000000b205', '00000000-0000-4000-8000-0000000000c2'),
  (gen_random_uuid(), 'seed-wh-10', '08:30 sharp. Meet at the board with the map.', now() - interval '20 minutes', 10, '00000000-0000-4000-8000-00000000b201', '00000000-0000-4000-8000-0000000000c2');

-- Backend Guild (c3)
INSERT INTO "Message" (id, "clientId", content, "sentAt", sequence, "memberId", "serverId") VALUES
  (gen_random_uuid(), 'seed-bg-01', 'Restricted server for the invite-only crowd. Keep it technical.', now() - interval '6 days', 1, '00000000-0000-4000-8000-00000000b301', '00000000-0000-4000-8000-0000000000c3'),
  (gen_random_uuid(), 'seed-bg-02', 'Proposal: retries with jittered backoff on the queue consumer, capped at five attempts.', now() - interval '5 days 20 hours', 2, '00000000-0000-4000-8000-00000000b302', '00000000-0000-4000-8000-0000000000c3'),
  (gen_random_uuid(), 'seed-bg-03', 'Fine by me. Do we log each attempt or only the final failure?', now() - interval '5 days 19 hours', 3, '00000000-0000-4000-8000-00000000b303', '00000000-0000-4000-8000-0000000000c3'),
  (gen_random_uuid(), 'seed-bg-04', 'Each attempt at debug level, the final failure at error with the payload id.', now() - interval '5 days 18 hours', 4, '00000000-0000-4000-8000-00000000b301', '00000000-0000-4000-8000-0000000000c3'),
  (gen_random_uuid(), 'seed-bg-05', 'Adding a dead-letter table too. Failed messages stay inspectable for 14 days.', now() - interval '5 days 17 hours', 5, '00000000-0000-4000-8000-00000000b302', '00000000-0000-4000-8000-0000000000c3'),
  (gen_random_uuid(), 'seed-bg-06', 'Then I will write the replay command next week.', now() - interval '5 days 16 hours', 6, '00000000-0000-4000-8000-00000000b303', '00000000-0000-4000-8000-0000000000c3');

-- Direct messages: Dev User with Alice and with Bob (the pair is stored with the smaller id first)
INSERT INTO "Conversation" (id, "userOneId", "userTwoId") VALUES
  ('00000000-0000-4000-8000-00000000d101', '00000000-0000-4000-8000-0000000000a1', '00000000-0000-4000-8000-0000000000a2'),
  ('00000000-0000-4000-8000-00000000d102', '00000000-0000-4000-8000-0000000000a1', '00000000-0000-4000-8000-0000000000a3');

INSERT INTO "DirectMessage" (id, content, "userId", "conversationId", "createdAt") VALUES
  (gen_random_uuid(), 'Did you get a chance to look at the stroke weights?', '00000000-0000-4000-8000-0000000000a2', '00000000-0000-4000-8000-00000000d101', now() - interval '1 day 12 hours'),
  (gen_random_uuid(), 'Yes, I left notes in Design Review. Flat caps look better.', '00000000-0000-4000-8000-0000000000a1', '00000000-0000-4000-8000-00000000d101', now() - interval '1 day 11 hours'),
  (gen_random_uuid(), 'Perfect, thanks. See you Thursday.', '00000000-0000-4000-8000-0000000000a2', '00000000-0000-4000-8000-00000000d101', now() - interval '1 day 10 hours'),
  (gen_random_uuid(), 'Can I borrow your stove on Sunday?', '00000000-0000-4000-8000-0000000000a3', '00000000-0000-4000-8000-00000000d102', now() - interval '2 days'),
  (gen_random_uuid(), 'Already packed.', '00000000-0000-4000-8000-0000000000a1', '00000000-0000-4000-8000-00000000d102', now() - interval '1 day 23 hours');
