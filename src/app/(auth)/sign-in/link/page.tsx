import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { currentUser } from "@/auth/page";
import { product } from "@/lib/product";
import { LeavesShop } from "../../leaves-shop";
import { LinkForm } from "./link-form";

export const metadata: Metadata = { title: "Finish signing in" };

/** Where the mailed link leads. Opening it changes nothing: the button uses the link. */
export default async function SignInLink({
  searchParams,
}: PageProps<"/sign-in/link">) {
  const query = await searchParams;
  if (!query.token) redirect("/sign-in?error=INVALID_TOKEN");
  // Better Auth refuses return addresses on other sites.
  const fields = ["token", "callbackURL", "errorCallbackURL"].flatMap(
    (name): [string, string][] => {
      const value = [query[name]].flat()[0];
      return value ? [[name, value]] : [];
    },
  );
  return (
    <>
      <h1 className="text-2xl font-semibold">Finish signing in</h1>
      <p className="mt-3">
        One more step, so that a mail program that opens links can't use yours
        up before you do.
      </p>
      {(await currentUser())?.guest && <LeavesShop />}
      <LinkForm fields={fields} name={product.name} />
    </>
  );
}
