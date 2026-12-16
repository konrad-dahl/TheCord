import NotFound from "@/site/NotFound";

// An address under the chat pages that is none of them: the proxy rewrites it here with status 404, so the missing page is
// drawn in the chat frame, with no Clerk in it (the main origin's is drawn by app/global-not-found.tsx, which has Clerk)
export default function Page() {
  return <NotFound only="en" />;
}
