import type { Metadata } from "next";
import { redirect } from "next/navigation";

import {
  DEVICE_CLEAR_PARAM,
  deviceClearFlag,
} from "@/features/auth/device-clear-notice";
import { LoginForm } from "@/features/auth/login-form";
import { getSessionUser } from "@/server/auth/session";

export const metadata: Metadata = { title: "Sign in" };
export const dynamic = "force-dynamic";

export default async function LoginPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  // Already signed in: showing a sign-in screen would just be confusing.
  if (await getSessionUser()) redirect("/today");

  // Checked against a fixed list; the address only picks which notice to show.
  const deviceClear = deviceClearFlag((await searchParams)[DEVICE_CLEAR_PARAM]);

  return <LoginForm deviceClear={deviceClear} />;
}
