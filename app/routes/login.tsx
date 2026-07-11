import { Form, redirect, useActionData } from "react-router";
import type { Route } from "./+types/login";
import { createSessionCookie } from "../lib/auth.server";

export async function action({ request }: Route.ActionArgs) {
  const form = await request.formData();
  const cookie = await createSessionCookie(String(form.get("password") ?? ""));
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
