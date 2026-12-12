import { redirect } from "react-router";
import type { Route } from "./+types/_app.follows";
import { requireAuth } from "../lib/auth.server";

export async function loader({ request }: Route.LoaderArgs) {
  await requireAuth(request);
  throw redirect("/series?follow=active");
}
