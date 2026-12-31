-- `pnpm spend --give-back` corrects a month after an outage. Written by hand.
-- It works as the owner of the tables, whom row security is forced on too. One
-- who may not pass over it would change nothing.
CREATE POLICY owner_corrects ON ai_months FOR UPDATE TO CURRENT_USER USING (true) WITH CHECK (true);
