import { NextResponse } from "next/server";
import { encodeBytes } from "./bytes";
import { commitPage } from "./commit-page";

/**
 * The answer to a commit or a message made in an epoch the group has left (audit 2.2.4, step 4): 409 with `code: "epoch_stale"`,
 * the epoch the group is in now and the commits the sender has to apply to get there (from the epoch it made its request in, at
 * most one page; `hasMore` says there are more). A device that lags behind cannot send until it has caught up, so once a commit
 * is accepted no message is created in the epoch before it. `error` keeps the text the clients already read.
 */
export async function staleAnswer(groupId: string, seenEpoch: bigint | number, nowEpoch: bigint | number): Promise<NextResponse> {
  const { rows, hasMore } = await commitPage(groupId, BigInt(seenEpoch));
  return NextResponse.json(
    {
      error: "The group has moved on",
      code: "epoch_stale",
      epoch: Number(nowEpoch),
      commits: rows.map((r) => ({ epoch: Number(r.epoch), commit: encodeBytes(r.commit) })),
      hasMore,
    },
    { status: 409 },
  );
}

/** The answer for a closed group (its channel stopped being private, or the owner restarted it): nothing more is accepted in it. */
export const closedAnswer = () => NextResponse.json({ error: "The group is closed", code: "group_closed" }, { status: 409 });
