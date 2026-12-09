import { headers } from "next/headers";
import { getAuthenticatedUser } from "@/lib/auth";
import { redirect } from "next/navigation";
import { auth } from "@clerk/nextjs/server";
import { prisma } from "@/lib/prisma";
import GdprActions from "@/components/settings/GdprActions";

export default async function SettingsPage() {
  const headersList = await headers();
  const user = await getAuthenticatedUser(headersList);

  if (!user) {
    (await auth()).redirectToSignIn({ returnBackUrl: "/settings" });
    return null;
  }

  // Fetch user data for display
  const userData = await prisma.user.findUnique({
    where: { id: user.id },
    include: {
      memberships: {
        include: {
          server: true,
        },
      },
      servers: true,
    },
  });

  if (!userData) {
    redirect("/");
  }

  const owned = userData.servers.length;
  const joined = userData.memberships.length;

  return (
    <div className="page">
      <header className="page-header">
        <h1 className="page-title">Settings</h1>
      </header>

      <section className="settings-section" aria-labelledby="settings-account">
        <h2 id="settings-account" className="settings-heading">Account</h2>
        <dl className="settings-list">
          <div className="settings-row">
            <dt>Name</dt>
            <dd>{userData.name || "Not set"}</dd>
          </div>
          <div className="settings-row">
            <dt>Email</dt>
            <dd>{userData.email}</dd>
          </div>
          <div className="settings-row">
            <dt>Member since</dt>
            <dd>
              {new Date(userData.createdAt).toLocaleDateString("en-GB", {
                day: "numeric",
                month: "long",
                year: "numeric",
              })}
            </dd>
          </div>
          <div className="settings-row">
            <dt>Servers</dt>
            <dd>
              {joined} {joined === 1 ? "server" : "servers"}, {owned} owned
            </dd>
          </div>
        </dl>
      </section>

      <GdprActions />
    </div>
  );
}
