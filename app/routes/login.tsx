import { Form, redirect, useActionData } from "react-router";
import type { Route } from "./+types/login";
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
    <Form method="post">
      <h1>did-I-read-that</h1>
      <input type="password" name="password" autoFocus />
      <button type="submit">Log in</button>
      {data?.error ? <p>{data.error}</p> : null}
    </Form>
  );
}
