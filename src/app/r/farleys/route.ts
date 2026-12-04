import { redirect } from "next/navigation";
import { NextRequest } from "next/server";
import { PAGES } from "@/utils/pages";

export async function GET(_req: NextRequest) {
  const params = new URLSearchParams({
    utm_source: "farleys",
    utm_medium: "qr",
    utm_campaign: "artist_of_the_month",
    referrer: PAGES.REDIRECTS.FARLEYS,
  });
  redirect(`${PAGES.PHOTOGRAPHY.FARLEYS_POTRERO}?${params.toString()}`);
}
