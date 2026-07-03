-- CreateTable
CREATE TABLE "ImportedChat" (
    "id" TEXT NOT NULL,
    "source" TEXT NOT NULL,
    "externalId" TEXT,
    "title" TEXT,
    "type" TEXT,
    "importedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "messageCount" INTEGER NOT NULL DEFAULT 0,
    "metaJson" JSONB,

    CONSTRAINT "ImportedChat_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ImportedMessage" (
    "id" TEXT NOT NULL,
    "chatId" TEXT NOT NULL,
    "externalId" TEXT,
    "direction" TEXT NOT NULL,
    "senderName" TEXT,
    "senderIdHash" TEXT,
    "text" TEXT NOT NULL,
    "textRedacted" TEXT NOT NULL,
    "date" TIMESTAMP(3),
    "metaJson" JSONB,

    CONSTRAINT "ImportedMessage_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ConversationExample" (
    "id" TEXT NOT NULL,
    "sourceChatId" TEXT,
    "userMessage" TEXT NOT NULL,
    "ownerReply" TEXT NOT NULL,
    "userIntent" TEXT,
    "dealStage" TEXT,
    "qualityScore" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "safetyScore" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "tags" TEXT[],
    "action" TEXT NOT NULL DEFAULT 'keep',
    "embedding" DOUBLE PRECISION[],
    "embeddingModel" TEXT,
    "embeddingDim" INTEGER,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ConversationExample_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "StyleChunk" (
    "id" TEXT NOT NULL,
    "type" TEXT NOT NULL,
    "title" TEXT,
    "content" TEXT NOT NULL,
    "tags" TEXT[],
    "source" TEXT,
    "score" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "embedding" DOUBLE PRECISION[],
    "embeddingModel" TEXT,
    "embeddingDim" INTEGER,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "StyleChunk_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "RedactionFinding" (
    "id" TEXT NOT NULL,
    "sourceType" TEXT NOT NULL,
    "sourceId" TEXT NOT NULL,
    "findingType" TEXT NOT NULL,
    "valueHash" TEXT NOT NULL,
    "action" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "RedactionFinding_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "ImportedChat_source_idx" ON "ImportedChat"("source");

-- CreateIndex
CREATE INDEX "ImportedMessage_chatId_idx" ON "ImportedMessage"("chatId");

-- CreateIndex
CREATE INDEX "ImportedMessage_direction_idx" ON "ImportedMessage"("direction");

-- CreateIndex
CREATE INDEX "ImportedMessage_date_idx" ON "ImportedMessage"("date");

-- CreateIndex
CREATE INDEX "ConversationExample_userIntent_idx" ON "ConversationExample"("userIntent");

-- CreateIndex
CREATE INDEX "ConversationExample_action_idx" ON "ConversationExample"("action");

-- CreateIndex
CREATE INDEX "StyleChunk_type_idx" ON "StyleChunk"("type");

-- CreateIndex
CREATE INDEX "RedactionFinding_sourceType_sourceId_idx" ON "RedactionFinding"("sourceType", "sourceId");

-- CreateIndex
CREATE INDEX "RedactionFinding_findingType_idx" ON "RedactionFinding"("findingType");

-- AddForeignKey
ALTER TABLE "ImportedMessage" ADD CONSTRAINT "ImportedMessage_chatId_fkey" FOREIGN KEY ("chatId") REFERENCES "ImportedChat"("id") ON DELETE CASCADE ON UPDATE CASCADE;
