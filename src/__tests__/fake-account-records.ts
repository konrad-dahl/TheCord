// The devices, passkeys, push addresses and invites the data export reads beside a person's words. The stand-ins of the other
// export tests spread `models` in and have none; a test about them seeds `rows`.
type Row = Record<string, unknown>;

export function createAccountRecords() {
  const rows = { e2eeDevice: [] as Row[], passkey: [] as Row[], pushSubscription: [] as Row[], invite: [] as Row[] };
  const table = (name: keyof typeof rows) => ({
    findMany: async ({ where }: { where: Row }) => rows[name].filter((row) => Object.entries(where).every(([key, value]) => row[key] === value)),
  });
  return { rows, models: { e2eeDevice: table("e2eeDevice"), passkey: table("passkey"), pushSubscription: table("pushSubscription"), invite: table("invite") } };
}
