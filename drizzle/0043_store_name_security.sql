-- The app reads the shop's name for the crew's prompts, and never writes it.
-- Written by hand, see 0028. The sign-in role stores it, as it may write them all.
GRANT SELECT (name) ON stores TO shepley_app;
