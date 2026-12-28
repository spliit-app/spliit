-- CreateTable
CREATE TABLE "OidcAccount" (
    "id" TEXT NOT NULL,
    "issuer" TEXT NOT NULL,
    "subject" TEXT NOT NULL,

    CONSTRAINT "OidcAccount_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "GroupAccess" (
    "groupId" TEXT NOT NULL,
    "invite" TEXT NOT NULL,

    CONSTRAINT "GroupAccess_pkey" PRIMARY KEY ("groupId")
);

-- CreateTable
CREATE TABLE "OidcBrowser" (
    "id" TEXT NOT NULL,
    "expires" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "OidcBrowser_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "OidcSession" (
    "id" TEXT NOT NULL,
    "accountId" TEXT NOT NULL,
    "browserId" TEXT NOT NULL,
    "expires" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "OidcSession_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "OidcAttempt" (
    "state" TEXT NOT NULL,
    "browserId" TEXT NOT NULL,
    "claimed" BOOLEAN NOT NULL DEFAULT false,
    "nonce" TEXT NOT NULL,
    "verifier" TEXT NOT NULL,
    "invite" TEXT,
    "expires" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "OidcAttempt_pkey" PRIMARY KEY ("state")
);

-- CreateTable
CREATE TABLE "_GroupAccessToOidcAccount" (
    "A" TEXT NOT NULL,
    "B" TEXT NOT NULL,

    CONSTRAINT "_GroupAccessToOidcAccount_AB_pkey" PRIMARY KEY ("A","B")
);

-- CreateIndex
CREATE UNIQUE INDEX "OidcAccount_issuer_subject_key" ON "OidcAccount"("issuer", "subject");

-- CreateIndex
CREATE UNIQUE INDEX "GroupAccess_invite_key" ON "GroupAccess"("invite");

-- CreateIndex
CREATE INDEX "OidcBrowser_expires_idx" ON "OidcBrowser"("expires");

-- CreateIndex
CREATE UNIQUE INDEX "OidcSession_browserId_key" ON "OidcSession"("browserId");

-- CreateIndex
CREATE INDEX "OidcSession_expires_idx" ON "OidcSession"("expires");

-- CreateIndex
CREATE INDEX "OidcAttempt_expires_idx" ON "OidcAttempt"("expires");

-- CreateIndex
CREATE INDEX "OidcAttempt_browserId_idx" ON "OidcAttempt"("browserId");

-- CreateIndex
CREATE INDEX "_GroupAccessToOidcAccount_B_index" ON "_GroupAccessToOidcAccount"("B");

-- AddForeignKey
ALTER TABLE "GroupAccess" ADD CONSTRAINT "GroupAccess_groupId_fkey" FOREIGN KEY ("groupId") REFERENCES "Group"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "OidcSession" ADD CONSTRAINT "OidcSession_browserId_fkey" FOREIGN KEY ("browserId") REFERENCES "OidcBrowser"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "OidcSession" ADD CONSTRAINT "OidcSession_accountId_fkey" FOREIGN KEY ("accountId") REFERENCES "OidcAccount"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "OidcAttempt" ADD CONSTRAINT "OidcAttempt_browserId_fkey" FOREIGN KEY ("browserId") REFERENCES "OidcBrowser"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "_GroupAccessToOidcAccount" ADD CONSTRAINT "_GroupAccessToOidcAccount_A_fkey" FOREIGN KEY ("A") REFERENCES "GroupAccess"("groupId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "_GroupAccessToOidcAccount" ADD CONSTRAINT "_GroupAccessToOidcAccount_B_fkey" FOREIGN KEY ("B") REFERENCES "OidcAccount"("id") ON DELETE CASCADE ON UPDATE CASCADE;
