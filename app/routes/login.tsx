import { data as withStatus, Form, redirect, useActionData } from "react-router";
import type { Route } from "./+types/login";
import { Button } from "../components/Button";
import { Card } from "../components/Card";
import { Input } from "../components/Input";
import { createSessionCookie } from "../lib/auth.server";
import { createLoginThrottle, waitText } from "../lib/login-throttle";

const throttle = createLoginThrottle();

export async function action({ request }: Route.ActionArgs) {
  const form = await request.formData();
  // Checked after the form has arrived, so tries sent all at once can't get past it together.
  const wait = throttle.waitMs();
  if (wait > 0) return withStatus({ error: waitText(wait) }, { status: 429 });
  // The page's own address, as the browser sees it: a proxy forwards an HTTPS login over plain HTTP.
  const secure = !!request.headers.get("Origin")?.startsWith("https://");
  let cookie: string | null;
  try {
    cookie = await createSessionCookie(String(form.get("password") ?? ""), { secure });
  } catch (e) {
    return { error: e instanceof Error ? e.message : "Server misconfigured" };
  }
  if (!cookie) {
    throttle.failed();
    return { error: "Wrong password" };
  }
  throttle.succeeded();
  return redirect("/", { headers: { "Set-Cookie": cookie } });
}

export default function Login() {
  const data = useActionData<typeof action>();
  return (
    <div className="flex min-h-dvh items-center justify-center bg-gray-50 px-4 dark:bg-gray-950">
      <Card className="w-full max-w-sm">
        <Form method="post" className="space-y-4">
          <h1 className="text-balance text-2xl font-serif font-semibold text-gray-900 dark:text-gray-50">Earmark</h1>
          <Input type="password" name="password" autoFocus placeholder="Password" className="w-full" />
          <Button type="submit" className="w-full">Log in</Button>
          {data?.error ? <p className="text-sm text-red-600 dark:text-red-400">{data.error}</p> : null}
        </Form>
      </Card>
    </div>
  );
}
