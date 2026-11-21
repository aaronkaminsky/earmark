import { Form, redirect, useActionData } from "react-router";
import type { Route } from "./+types/login";
import { Button } from "../components/Button";
import { Card } from "../components/Card";
import { Input } from "../components/Input";
import { createSessionCookie } from "../lib/auth.server";

export async function action({ request }: Route.ActionArgs) {
  const form = await request.formData();
  let cookie: string | null;
  try {
    cookie = await createSessionCookie(String(form.get("password") ?? ""));
  } catch (e) {
    return { error: e instanceof Error ? e.message : "Server misconfigured" };
  }
  if (!cookie) return { error: "Wrong password" };
  return redirect("/", { headers: { "Set-Cookie": cookie } });
}

export default function Login() {
  const data = useActionData<typeof action>();
  return (
    <div className="flex min-h-dvh items-center justify-center bg-gray-50 px-4 dark:bg-gray-950">
      <Card className="w-full max-w-sm">
        <Form method="post" className="space-y-4">
          <h1 className="text-balance text-2xl font-serif font-semibold text-gray-900 dark:text-gray-50">did-I-read-that</h1>
          <Input type="password" name="password" autoFocus placeholder="Password" className="w-full" />
          <Button type="submit" className="w-full">Log in</Button>
          {data?.error ? <p className="text-sm text-red-600 dark:text-red-400">{data.error}</p> : null}
        </Form>
      </Card>
    </div>
  );
}
