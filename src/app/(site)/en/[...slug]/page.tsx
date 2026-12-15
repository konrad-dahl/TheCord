// An address under /en that matches no page. Answering 404 from a page inside the English layout draws the 404 text between
// that layout's header and footer, in English, with <html lang="en">: a global 404 page sits above both layouts and
// cannot know the language of the address.
import { notFound } from "next/navigation";

export default function UnmatchedEn(): never {
  notFound();
}
