// What the reward and punishment stores share: reading their tag fresh, and
// one step at a time across the tabs of a browser. (Without a secure context
// there are no Web Locks; two tabs then behave like two devices.)

import type { Id } from "../core/types.ts";
import type { StashClient } from "../stash/client.ts";
import type { CustomFields } from "../stash/fields.ts";
import { FIND_TAG_FIELDS, type FindTagFieldsResult } from "./queries.ts";

interface Locks {
  request<T>(name: string, run: () => Promise<T>): Promise<T>;
}

export function exclusively<T>(name: string, run: () => Promise<T>): Promise<T> {
  const locks = (globalThis.navigator as { locks?: Locks } | undefined)?.locks;
  return locks ? locks.request(name, run) : run();
}

export async function readTagFields(client: StashClient, tagId: Id): Promise<CustomFields> {
  const res = await client.gql<FindTagFieldsResult>(FIND_TAG_FIELDS, { ids: [tagId], filter: { per_page: -1 } });
  const tag = res.findTags.tags.find((t) => t.id === tagId);
  if (!tag) throw new Error("the tag is gone");
  return tag.custom_fields ?? {};
}
