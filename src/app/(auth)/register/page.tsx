import { Suspense } from "react";
import type { Metadata } from "next";
import { redirect } from "next/navigation";

import { RegisterForm } from "@/features/auth/register-form";
import { getSessionUser } from "@/server/auth/session";

export const metadata: Metadata = { title: "Create account" };
export const dynamic = "force-dynamic";

export default async function RegisterPage() {
  if (await getSessionUser()) redirect("/today");

  // RegisterForm reads the `?invite=` param via useSearchParams, which requires
  // a Suspense boundary above it.
  return (
    <Suspense>
      <RegisterForm />
    </Suspense>
  );
}
