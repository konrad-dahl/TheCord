// An address at the root that matches no page. Answering 404 from a page inside the Swedish layout draws the 404 text
// between that layout's header and footer, in Swedish, with <html lang="sv">. Addresses under /en are caught by
// the English group's own catch-all, which is more specific.
import { notFound } from "next/navigation";

export default function UnmatchedSv(): never {
  notFound();
}
