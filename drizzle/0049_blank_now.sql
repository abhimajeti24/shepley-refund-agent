-- What `blank_case` deletes, in a function of its own. Written by hand.
-- `blank_case` still asks whether a case is due, and the app still calls only
-- that. `pnpm forget` calls this one, for the customer whom a shop wants to have
-- deleted now. So nobody gets a right to it: the app could delete what is needed.
-- Whoever calls it has locked the case. Without a case it looks after the
-- customers and their orders alone.
CREATE FUNCTION blank_now(which text) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  ws text := current_setting('app.workspace_id', true);
  held text[];
  needed int[];
BEGIN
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
  -- The next statement sees what it stored, and decides. One that was blanked
  -- before and still has an order is among them, for what is said further down.
  held := ARRAY(
    SELECT c.id FROM public.shop_customers c
      WHERE c.workspace_id = ws
        AND (c.name <> '' OR c.email <> '' OR EXISTS (
          SELECT FROM public.shop_orders o
          WHERE o.workspace_id = ws AND o.customer_id = c.id))
        AND NOT EXISTS (
          SELECT FROM public.cases k
          WHERE k.workspace_id = ws AND k.customer_id = c.id
            AND k.blanked_at IS NULL)
      ORDER BY c.id
      FOR UPDATE);
  -- The orders that a case rests on which is not blanked.
  needed := ARRAY(
    SELECT p.order_number FROM public.proposals p
      JOIN public.cases k ON k.workspace_id = ws AND k.id = p.case_id
      WHERE p.workspace_id = ws AND k.blanked_at IS NULL
        AND p.order_number IS NOT NULL
    UNION ALL
    SELECT (a.facts->>'orderNumber')::int FROM public.asks a
      JOIN public.cases k ON k.workspace_id = ws AND k.id = a.case_id
      WHERE a.workspace_id = ws AND k.blanked_at IS NULL
        AND a.facts->>'orderNumber' IS NOT NULL);
  UPDATE public.shop_customers c SET name = '', email = '', copied_at = NULL
    WHERE c.workspace_id = ws AND c.id = ANY (held)
      AND NOT EXISTS (
        SELECT FROM public.cases k
        WHERE k.workspace_id = ws AND k.customer_id = c.id
          AND k.blanked_at IS NULL)
      AND NOT EXISTS (
        SELECT FROM public.shop_orders o
        WHERE o.workspace_id = ws AND o.customer_id = c.id
          AND o.number = ANY (needed));

  -- From here on it counts that a customer has no name and no address. No copy
  -- stores one like that, so they were blanked: above, or by `pnpm forget`, which
  -- does it also where somebody else's case still rests on their order. That
  -- order goes later, with that case.
  --
  -- An item that staff typed by hand has a product of its own, see rowOfLine in
  -- src/shopify/order.ts, and its words can name a customer. One whose product was
  -- deleted at Shopify looks the same here, and so does one that no order holds
  -- any more. All of this before the orders go, which take the lines
  -- along and leave the product.
  UPDATE public.shop_products p SET name = 'An item whose name was deleted', sku = NULL
    WHERE p.workspace_id = ws AND p.id LIKE 'line-%'
      AND (p.name <> 'An item whose name was deleted' OR p.sku IS NOT NULL)
      AND NOT EXISTS (
        SELECT FROM public.shop_order_lines l
          JOIN public.shop_orders o ON o.workspace_id = ws AND o.id = l.order_id
          JOIN public.shop_customers c
            ON c.workspace_id = ws AND c.id = o.customer_id
          WHERE l.workspace_id = ws AND l.product_id = p.id
            AND (c.name <> '' OR c.email <> ''));

  -- An order stays as the record of what a case did. A refund that the shop made
  -- itself in Shopify has no case, and goes with its order. As a rule neither
  -- comes back when the customer writes again: Shopify shows the orders of the
  -- last 60 days only.
  DELETE FROM public.shop_actions a
    USING public.shop_orders o, public.shop_customers c
    WHERE a.workspace_id = ws AND o.workspace_id = ws AND o.id = a.order_id
      AND c.workspace_id = ws AND c.id = o.customer_id AND c.id = ANY (held)
      AND c.name = '' AND c.email = '' AND o.number <> ALL (needed)
      AND NOT EXISTS (
        SELECT FROM public.shop_actions d
        WHERE d.workspace_id = ws AND d.order_id = o.id
          AND d.case_id IS NOT NULL);
  DELETE FROM public.shop_orders o USING public.shop_customers c
    WHERE o.workspace_id = ws
      AND c.workspace_id = ws AND c.id = o.customer_id AND c.id = ANY (held)
      AND c.name = '' AND c.email = '' AND o.number <> ALL (needed)
      AND NOT EXISTS (
        SELECT FROM public.shop_actions a
        WHERE a.workspace_id = ws AND a.order_id = o.id);
END
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION blank_now(text) FROM PUBLIC;
--> statement-breakpoint
-- True when it deleted. False for everything else, without saying why: no such
-- case, one of another workspace or of a sample shop, one that is not due, one
-- that is done. The three times stand in src/daily/kept.ts too, and a test holds
-- both to the same. Who may call it stays as it was, see 0032.
CREATE OR REPLACE FUNCTION blank_case(which text) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  ws text := current_setting('app.workspace_id', true);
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

  PERFORM public.blank_now(which);
  RETURN true;
END
$$;
--> statement-breakpoint
-- For the owner of the tables, as in 0032: it may not pass over row security
-- everywhere, and would find nothing and report no error.
CREATE POLICY blanking ON shop_products TO CURRENT_USER
  USING (workspace_id = current_setting('app.workspace_id', true))
  WITH CHECK (workspace_id = current_setting('app.workspace_id', true));
--> statement-breakpoint
CREATE POLICY blanking ON shop_order_lines FOR SELECT TO CURRENT_USER
  USING (workspace_id = current_setting('app.workspace_id', true));
--> statement-breakpoint
-- `pnpm forget` counts the answers that were saved from the deleted cases.
CREATE POLICY blanking ON answers FOR SELECT TO CURRENT_USER
  USING (workspace_id = current_setting('app.workspace_id', true));
--> statement-breakpoint
-- And it finds a store by its address, before its workspace is known.
CREATE POLICY owner ON stores FOR SELECT TO CURRENT_USER USING (true);
