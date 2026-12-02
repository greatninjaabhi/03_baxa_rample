import { redirect } from "next/navigation";

/** Posted videos now live on My videos. */
export default function Posted() {
  redirect("/drafts#posted");
}
