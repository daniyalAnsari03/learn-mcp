-- One membership per person per company. Without this, two rows for the same
-- (company, user) with different roles could make the role check ambiguous.
create unique index "member_organizationId_userId_uidx" on "member" ("organizationId", "userId");
