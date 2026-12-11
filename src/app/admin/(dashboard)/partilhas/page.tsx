import { redirect } from "next/navigation";

type SearchParams = Promise<{ auto?: string }>;

/** Partilhas: só há o modo Fast. */
export default async function PartilhasPage({
  searchParams,
}: {
  searchParams: SearchParams;
}) {
  const { auto } = await searchParams;
  redirect(
    auto && /^[0-9a-f-]{36}$/i.test(auto)
      ? `/admin/partilhas/fast?auto=${auto}`
      : "/admin/partilhas/fast",
  );
}
