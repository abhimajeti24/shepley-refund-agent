import { ACCOUNT, nameWorkspace, signInAsNewPerson, test } from "./fixtures";

test("one account with a full shop, shared by the tests that only look", async ({
  page,
}) => {
  await signInAsNewPerson(page);
  await nameWorkspace(page);
  await page.context().storageState({ path: ACCOUNT });
});
