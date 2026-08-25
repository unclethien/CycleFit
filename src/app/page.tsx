import { redirect } from "next/navigation";

import { getSessionUser } from "@/server/auth/session";
import { isFirstUserBootstrap } from "@/server/auth/invites";

/**
 * Entry point. Nothing renders here — the root only decides where the visitor
 * belongs, so `start_url: "/today"` and a bare domain visit behave the same.
 */
export default async function RootPage() {
  const user = await getSessionUser();
  if (user) redirect("/today");

  // A fresh instance sends its very first visitor straight into registration;
  // there is no account to sign in to yet.
  if (await isFirstUserBootstrap()) redirect("/register");

  redirect("/login");
}
