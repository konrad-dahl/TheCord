import { headers } from "next/headers";
import { getAuthenticatedUser } from "@/lib/auth";
import LoginButton from "@/components/auth/LoginButton";
import Link from "next/link";
import Icon from "@/components/Icon";

const steps = [
  {
    title: "Create a server",
    text: "Give it a name. Mark it read only for guests when only owners and moderators should post.",
  },
  {
    title: "Invite people",
    text: "Every server has its own invite link. Whoever opens it signs in and joins as a guest.",
  },
  {
    title: "Promote moderators",
    text: "Owners make guests moderators. The server checks the role on every request, whatever the page shows.",
  },
];

// Who may do what, read from src/lib/rbac.ts. Order of the columns: owner, moderator, guest.
const abilities: { action: string; allowed: [boolean, boolean, boolean] }[] = [
  { action: "Post in a server that is read only for guests", allowed: [true, true, false] },
  { action: "Delete their own messages", allowed: [true, true, true] },
  { action: "Delete messages from guests and moderators", allowed: [true, true, false] },
  { action: "Remove a guest", allowed: [true, true, false] },
  { action: "Remove a moderator", allowed: [true, false, false] },
  { action: "Change someone's role", allowed: [true, false, false] },
  { action: "Delete the server", allowed: [true, false, false] },
];

const roles = ["Owner", "Moderator", "Guest"] as const;

export default async function Home() {
  const headersList = await headers();
  const user = await getAuthenticatedUser(headersList);

  return (
    <div className="landing">
      <section className="landing-hero">
        <div className="landing-hero-text">
          <h1 className="landing-title">Chat servers for closed groups</h1>
          <p className="landing-lead">
            Create a server, share its invite link and talk. Owners, moderators and guests each get
            the permissions their role carries.
          </p>
          <div className="landing-cta">
            {user ? (
              <Link href="/servers" className="btn">
                Continue to servers
              </Link>
            ) : (
              <LoginButton />
            )}
            <p className="landing-note">
              A showcase project. Export or delete everything you create from Settings.
            </p>
          </div>
        </div>

        <table className="roles-table">
          <caption>Who can do what</caption>
          <thead>
            <tr>
              <th scope="col">
                <span className="sr-only">Action</span>
              </th>
              {roles.map((role) => (
                <th key={role} scope="col" className={`role-label role-${role.toLowerCase()}`}>
                  {role}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {abilities.map(({ action, allowed }) => (
              <tr key={action}>
                <th scope="row">{action}</th>
                {allowed.map((yes, index) => (
                  <td key={roles[index]}>
                    {yes ? (
                      <>
                        <Icon name="check" size={18} />
                        <span className="sr-only">Yes</span>
                      </>
                    ) : (
                      <span className="sr-only">No</span>
                    )}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </section>

      <section className="landing-section" aria-labelledby="landing-how">
        <div className="landing-section-inner">
          <h2 id="landing-how" className="landing-section-title">How it works</h2>
          <ol className="landing-steps">
            {steps.map((step, index) => (
              <li key={step.title} className="landing-step">
                <span className="landing-step-number">{String(index + 1).padStart(2, "0")}</span>
                <h3>{step.title}</h3>
                <p>{step.text}</p>
              </li>
            ))}
          </ol>
        </div>
      </section>

      <section className="landing-section" aria-labelledby="landing-where">
        <div className="landing-section-inner">
          <h2 id="landing-where" className="landing-section-title">Where it runs</h2>
          <p className="landing-where">
            One container and its own PostgreSQL database on one server. Signing in is the only
            call to an outside service, and that service is Clerk.
          </p>
        </div>
      </section>
    </div>
  );
}
