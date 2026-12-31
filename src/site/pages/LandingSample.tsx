import { getT, type Lang } from "@/i18n/dictionary";
import { firstGrapheme } from "@/lib/graphemes";

// Nobody real, so no id to take a colour from: each is given one
const TINT: Record<string, string> = { Carla: "tint-7", Bob: "tint-1", Alice: "tint-0" };

/**
 * A few lines between invented people on the start page, in the chat's own bubbles, so that a visitor sees what it looks like inside.
 * It is a picture of a conversation: the whole of it has one label for a screen reader, and nothing in it can be pressed.
 */
export default function LandingSample({ lang }: { lang: Lang }) {
  const { t } = getT(lang);
  const { label, server, lines } = t.landing.sample;
  return (
    <div className="landing-sample" role="img" aria-label={label}>
      <div className="landing-sample-head tint-5">{server}</div>
      {lines.map(({ name, text }, index) => {
        const again = lines[index - 1]?.name === name;
        return (
          <div key={text} className={`message-item ${TINT[name]}${again ? " is-grouped" : ""}`}>
            {again ? <span /> : <span className={`avatar message-avatar is-tinted ${TINT[name]}`}>{firstGrapheme(name)}</span>}
            <div className="message-content">
              {!again && (
                <div className="message-header">
                  <span className="message-author">{name}</span>
                </div>
              )}
              <div className="message-bubble">
                <div className="message-text">{text}</div>
              </div>
            </div>
          </div>
        );
      })}
    </div>
  );
}
