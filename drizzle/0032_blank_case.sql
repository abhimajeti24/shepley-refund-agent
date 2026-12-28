-- Deletes what a case holds of its customer, once it may. Written by hand.
-- The app may add to a case's history and never change it. This function is the
-- one way past that, so it decides by itself whether it may: whoever calls it,
-- with whatever id, deletes nothing that is still needed.
--
-- It works with the rights of whoever owns the tables. Every table here forces
-- row-level security on its owner too, and an owner who may not pass over it
-- would see no row, delete nothing, and report no error. So the owner gets one
-- policy more on each table the function touches, held to the same workspace.
-- What goes with an order by its foreign key needs none.
CREATE POLICY blanking ON stores FOR SELECT TO CURRENT_USER
  USING (workspace_id = current_setting('app.workspace_id', true));
--> statement-breakpoint
CREATE POLICY blanking ON executions FOR SELECT TO CURRENT_USER
  USING (workspace_id = current_setting('app.workspace_id', true));
--> statement-breakpoint
CREATE POLICY blanking ON shop_actions TO CURRENT_USER
  USING (workspace_id = current_setting('app.workspace_id', true))
  WITH CHECK (workspace_id = current_setting('app.workspace_id', true));
--> statement-breakpoint
CREATE POLICY blanking ON cases TO CURRENT_USER
  USING (workspace_id = current_setting('app.workspace_id', true))
  WITH CHECK (workspace_id = current_setting('app.workspace_id', true));
--> statement-breakpoint
CREATE POLICY blanking ON case_events TO CURRENT_USER
  USING (workspace_id = current_setting('app.workspace_id', true))
  WITH CHECK (workspace_id = current_setting('app.workspace_id', true));
--> statement-breakpoint
CREATE POLICY blanking ON proposals TO CURRENT_USER
  USING (workspace_id = current_setting('app.workspace_id', true))
  WITH CHECK (workspace_id = current_setting('app.workspace_id', true));
--> statement-breakpoint
CREATE POLICY blanking ON asks TO CURRENT_USER
  USING (workspace_id = current_setting('app.workspace_id', true))
  WITH CHECK (workspace_id = current_setting('app.workspace_id', true));
--> statement-breakpoint
CREATE POLICY blanking ON decisions TO CURRENT_USER
  USING (workspace_id = current_setting('app.workspace_id', true))
  WITH CHECK (workspace_id = current_setting('app.workspace_id', true));
--> statement-breakpoint
CREATE POLICY blanking ON shop_customers TO CURRENT_USER
  USING (workspace_id = current_setting('app.workspace_id', true))
  WITH CHECK (workspace_id = current_setting('app.workspace_id', true));
--> statement-breakpoint
CREATE POLICY blanking ON shop_orders TO CURRENT_USER
  USING (workspace_id = current_setting('app.workspace_id', true))
  WITH CHECK (workspace_id = current_setting('app.workspace_id', true));
--> statement-breakpoint
-- True when it deleted. False for everything else, without saying why: no such
-- case, one of another workspace or of a sample shop, one that is not due, one
-- that is done. The three times stand in src/daily/kept.ts too, and a test holds
-- both to the same.
CREATE FUNCTION blank_case(which text) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  ws text := current_setting('app.workspace_id', true);
  held text[];
  gone text[];
BEGIN
  -- First, and for everything below: whoever is adding to this case is waited
  -- for, and whoever comes now waits for this. Each statement after it sees
  -- what was stored in the meantime.
  PERFORM FROM public.cases c
    WHERE c.workspace_id = ws AND c.id = which AND c.blanked_at IS NULL
    FOR UPDATE;
  IF NOT FOUND THEN RETURN false; END IF;

  -- Without a row in stores it is a sample shop. In hours, as a day has not
  -- always 24 of them where the clocks change.
  PERFORM FROM public.stores s
    JOIN public.cases c ON c.workspace_id = s.workspace_id
    WHERE s.workspace_id = ws AND c.id = which AND (
      s.removed_at < now() - interval '48 hours'
      OR s.lost_at < now() - 30 * interval '24 hours'
      OR c.state IN ('closed', 'taken_over') AND greatest(
        c.created_at,
        (SELECT max(e.created_at) FROM public.case_events e
          WHERE e.workspace_id = ws AND e.case_id = which),
        (SELECT max(a.created_at) FROM public.asks a
          WHERE a.workspace_id = ws AND a.case_id = which),
        (SELECT max(d.created_at) FROM public.decisions d
          JOIN public.asks a ON a.workspace_id = ws AND a.id = d.ask_id
          WHERE d.workspace_id = ws AND a.case_id = which),
        (SELECT max(greatest(x.created_at, x.updated_at)) FROM public.executions x
          JOIN public.proposals p ON p.workspace_id = ws AND p.id = x.proposal_id
          WHERE x.workspace_id = ws AND p.case_id = which)
      ) < now() - 90 * interval '24 hours'
    );
  IF NOT FOUND THEN RETURN false; END IF;

  -- A kind of event that comes later loses its data too, until somebody says
  -- here what of it may stay.
  UPDATE public.case_events SET data = CASE kind
      WHEN 'decision' THEN data - 'reason'
      WHEN 'undo' THEN data
      ELSE '{}'
    END
    WHERE workspace_id = ws AND case_id = which;
  -- The model fills the clauses, and could have put the customer's words there. An
  -- item is only ever stored when the order has it, see checkProposal.
  UPDATE public.proposals SET reply = '', clauses = (
      SELECT coalesce(jsonb_agg(c.word ORDER BY c.place), '[]')
      FROM jsonb_array_elements_text(clauses) WITH ORDINALITY c (word, place)
      WHERE c.word ~ '^\d{1,2}\.\d{1,2}$')
    WHERE workspace_id = ws AND case_id = which;
  UPDATE public.decisions d SET reason = NULL
    FROM public.asks a
    WHERE d.workspace_id = ws AND a.workspace_id = ws
      AND a.id = d.ask_id AND a.case_id = which;
  UPDATE public.asks SET question = '', would_do = '', found = '[]', open = NULL
    WHERE workspace_id = ws AND case_id = which;
  UPDATE public.cases SET from_email = '', subject = '', message = '',
      reply = NULL, ask = NULL, replay = NULL, idempotency_key = NULL,
      blanked_at = now()
    WHERE workspace_id = ws AND id = which;

  -- Whoever has no case left that is not blanked. Not only this one's customer:
  -- a copy that finds nobody at Shopify any more takes the customer off a case,
  -- and that case can still rest on an order of theirs. They are locked first, in
  -- one order, which waits for a copy that is storing one of them for a new case.
  -- The next statement sees what it stored, and decides.
  held := ARRAY(
    SELECT c.id FROM public.shop_customers c
      WHERE c.workspace_id = ws AND (c.name <> '' OR c.email <> '')
        AND NOT EXISTS (
          SELECT FROM public.cases k
          WHERE k.workspace_id = ws AND k.customer_id = c.id
            AND k.blanked_at IS NULL)
      ORDER BY c.id
      FOR UPDATE);
  WITH blank AS (
    UPDATE public.shop_customers c SET name = '', email = '', copied_at = NULL
      WHERE c.workspace_id = ws AND c.id = ANY (held)
        AND NOT EXISTS (
          SELECT FROM public.cases k
          WHERE k.workspace_id = ws AND k.customer_id = c.id
            AND k.blanked_at IS NULL)
        AND NOT EXISTS (
          SELECT FROM public.shop_orders o
          WHERE o.workspace_id = ws AND o.customer_id = c.id AND o.number IN (
            SELECT p.order_number FROM public.proposals p
              JOIN public.cases k ON k.workspace_id = ws AND k.id = p.case_id
              WHERE p.workspace_id = ws AND k.blanked_at IS NULL
                AND p.order_number IS NOT NULL
            UNION ALL
            SELECT (a.facts->>'orderNumber')::int FROM public.asks a
              JOIN public.cases k ON k.workspace_id = ws AND k.id = a.case_id
              WHERE a.workspace_id = ws AND k.blanked_at IS NULL
                AND a.facts->>'orderNumber' IS NOT NULL))
      RETURNING c.id)
  SELECT array_agg(id) INTO gone FROM blank;

  -- An order stays as the record of what a case did. A refund that the shop made
  -- itself in Shopify has no case, and goes with its order. As a rule neither
  -- comes back when the customer writes again: Shopify shows the orders of the
  -- last 60 days only.
  DELETE FROM public.shop_actions a USING public.shop_orders o
    WHERE a.workspace_id = ws AND o.workspace_id = ws AND o.id = a.order_id
      AND o.customer_id = ANY (gone)
      AND NOT EXISTS (
        SELECT FROM public.shop_actions d
        WHERE d.workspace_id = ws AND d.order_id = o.id
          AND d.case_id IS NOT NULL);
  DELETE FROM public.shop_orders o
    WHERE o.workspace_id = ws AND o.customer_id = ANY (gone)
      AND NOT EXISTS (
        SELECT FROM public.shop_actions a
        WHERE a.workspace_id = ws AND a.order_id = o.id);
  RETURN true;
END
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION blank_case(text) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION blank_case(text) TO shepley_app;
--> statement-breakpoint
-- What was deleted does not come back: a run that is still writing, or a person
-- with the page open, is refused. It works with the rights of whoever writes.
CREATE FUNCTION stays_blank() RETURNS trigger
LANGUAGE plpgsql SET search_path = ''
AS $$
DECLARE
  of_case text;
  blanked timestamptz;
BEGIN
  IF TG_TABLE_NAME = 'cases' THEN
    blanked := OLD.blanked_at;
  ELSE
    IF TG_TABLE_NAME = 'decisions' THEN
      SELECT a.case_id INTO of_case FROM public.asks a
        WHERE a.workspace_id = NEW.workspace_id AND a.id = NEW.ask_id;
    ELSE
      of_case := NEW.case_id;
    END IF;
    -- The lock its foreign key takes a moment later. Taken here, it waits for a
    -- blank_case that is at work, and then sees what that did.
    SELECT c.blanked_at INTO blanked FROM public.cases c
      WHERE c.workspace_id = NEW.workspace_id AND c.id = of_case
      FOR KEY SHARE;
  END IF;
  IF blanked IS NOT NULL THEN
    RAISE EXCEPTION 'The customer''s words of this case were deleted';
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION stays_blank() FROM PUBLIC;
--> statement-breakpoint
CREATE TRIGGER stays_blank BEFORE UPDATE ON cases
  FOR EACH ROW EXECUTE FUNCTION stays_blank();
--> statement-breakpoint
CREATE TRIGGER stays_blank BEFORE INSERT ON case_events
  FOR EACH ROW EXECUTE FUNCTION stays_blank();
--> statement-breakpoint
CREATE TRIGGER stays_blank BEFORE INSERT ON proposals
  FOR EACH ROW EXECUTE FUNCTION stays_blank();
--> statement-breakpoint
CREATE TRIGGER stays_blank BEFORE INSERT ON asks
  FOR EACH ROW EXECUTE FUNCTION stays_blank();
--> statement-breakpoint
CREATE TRIGGER stays_blank BEFORE INSERT ON decisions
  FOR EACH ROW EXECUTE FUNCTION stays_blank();
