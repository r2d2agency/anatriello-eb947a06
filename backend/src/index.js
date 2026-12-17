/**
  * WhatsApp Multi-tenant Platform
 * Final fix for Meta Webhook Validation and Multi-tenant identifier mapping.
 */
import 'dotenv/config'; // Preload — side-effect import, loads .env BEFORE other modules
import { isTestMode } from './lib/test-mode.js'; // antes de qualquer módulo que use a rede

import express from 'express';
import cors from 'cors';
import fs from 'fs';
import path from 'path';
import cron from 'node-cron';
import crypto from 'crypto';
import authRoutes from './routes/auth.js';
import connectionsRoutes from './routes/connections.js';
import messagesRoutes from './routes/messages.js';
import contactsRoutes from './routes/contacts.js';
import campaignsRoutes from './routes/campaigns.js';
import organizationsRoutes from './routes/organizations.js';
import asaasRoutes from './routes/asaas.js';
import adminRoutes from './routes/admin.js';
import uploadsRoutes from './routes/uploads.js';
import notificationsRoutes from './routes/notifications.js';
import evolutionRoutes from './routes/evolution.js';
import wapiRoutes from './routes/wapi.js';
import uazapiRoutes from './routes/uazapi.js';
import chatRoutes from './routes/chat.js';
import quickRepliesRoutes from './routes/quick-replies.js';
import chatbotsRoutes from './routes/chatbots.js';
import departmentsRoutes from './routes/departments.js';
import flowsRoutes from './routes/flows.js';
import crmRoutes from './routes/crm.js';
import { phoneVariants } from './lib/crm-conversation.js';
import crmCarteiraRoutes from './routes/crm-carteira.js';
import apiTokensRoutes from './routes/api-tokens.js';
import mcpRoutes, { setInternalApiBase } from './mcp/mcp-server.js';
import crmAutomationRoutes from './routes/crm-automation.js';
import emailRoutes from './routes/email.js';
import googleCalendarRoutes from './routes/google-calendar.js';
import billingQueueRoutes from './routes/billing-queue.js';
import transcribeRoutes from './routes/transcribe.js';
import aiAgentsRoutes from './routes/ai-agents.js';
import externalFormsRoutes from './routes/external-forms.js';
import leadDistributionRoutes from './routes/lead-distribution.js';
import leadWebhooksRoutes from './routes/lead-webhooks.js';
import leadScoringRoutes from './routes/lead-scoring.js';
import conversationSummaryRoutes from './routes/conversation-summary.js';
import nurturingRoutes from './routes/nurturing.js';
import ctwaAnalyticsRoutes from './routes/ctwa-analytics.js';
import groupSecretaryRoutes from './routes/group-secretary.js';
import ghostRoutes from './routes/ghost.js';
import projectsRoutes from './routes/projects.js';
import devWorkspaceRoutes from './routes/dev-workspace.js';
import pushRoutes, { sendPushToOrgUsers } from './routes/push.js';
import { detectSalesSeoLead, updateSalesSeoEvolution } from './lib/sales-seo-service.js';
import taskBoardsRoutes from './routes/task-boards.js';
import taskPortalRoutes from './routes/task-portal.js';
import socialPostsRoutes from './routes/social-posts.js';
import leadGleegoRoutes from './routes/lead-gleego.js';
import globalAgentsRoutes from './routes/global-agents.js';
import metaTemplatesRoutes from './routes/meta-templates.js';
import metaLeadAdsRoutes, { webhookRouter as metaWebhookRouter, handlePageWebhook, validMetaSignature } from './routes/meta-lead-ads.js';
import { warnExpiringConnections } from './lib/meta-connect.js';
import { handleInboxWebhook } from './lib/meta-inbox.js';
import { handleCommentsWebhook } from './lib/social-comments.js';
import socialCommentsRoutes from './routes/social-comments.js';
import metaOauthRoutes from './routes/meta-oauth.js';
import docSignaturesRoutes from './routes/doc-signatures.js';
import rhRoutes from './routes/rh.js';
import appAccessTemplatesRoutes from './routes/app-access-templates.js';
import rhKioskRoutes from './routes/rh-kiosk.js';
import rhManagementRoutes from './routes/rh-management.js';
import rhPayrollExportRoutes from './routes/rh-payroll-export.js';
import rhDeductionsRoutes from './routes/rh-deductions.js';
import rhWhistleblowerRoutes from './routes/rh-whistleblower.js';
import rhWhistleblowerPublicRoutes from './routes/rh-whistleblower-public.js';
import timeclockRoutes from './routes/timeclock.js';
import companiesRoutes from './routes/companies.js';
import holdingRoutes from './routes/holding.js';
import promotorRoutes from './routes/promotor.js';
import rhDocumentLibraryRoutes from './routes/rh-document-library.js';
import merchandisingRoutes from './routes/merchandising.js';
import merchRoutesRoutes from './routes/merch-routes.js';
import accessControlRoutes from './routes/access-control.js';
import priceResearchRoutes from './routes/price-research.js';
import merchAnalyticsRoutes from './routes/merch-analytics.js';
import merchChecklistsRoutes from './routes/merch-checklists.js';
import anatrielloAiRoutes from './routes/anatriello-ai.js';
import promoterValidationsRoutes from './routes/promoter-validations.js';
import pdvBlocksRoutes from './routes/pdv-blocks.js';
import networkPortalRoutes from './routes/network-portal.js';
import agencyNetworkRequestsRoutes from './routes/agency-network-requests.js';
import promoterAccessRoutes from './routes/promoter-access.js';
import smartrouteRoutes, { ensureSmartRouteTables, runNightlyOptimizer, runCatchupOptimizer } from './routes/smartroute.js';
import smartrouteDriverRoutes from './routes/smartroute-driver.js';
import { sendWhatsapp } from './lib/sr-notify.js';

import smartrouteAIRoutes from './routes/smartroute-ai.js';
import smartroutePublicRoutes from './routes/smartroute-public.js';
import smartrouteReportsRoutes from './routes/smartroute-reports.js';
import smartrouteOpsRoutes from './routes/smartroute-ops.js';
import smartroutePlannerRoutes from './routes/smartroute-planner.js';

import promoterLeavesRoutes from './routes/promoter-leaves.js';
import accessControlDashboardRoutes from './routes/access-control-dashboard.js';
import appLogsRoutes from './routes/app-logs.js';
import managerRoutes from './routes/manager.js';
import telehealthRoutes from './routes/telehealth.js';
import linkPreviewRoutes from './routes/link-preview.js';
import salesSeoRoutes from './routes/sales-seo.js';
import metaAdminRoutes from './routes/meta-admin.js';
import instagramAutomationRoutes from './routes/instagram-automation.js';
import healthRoutes from './routes/health.js';
import surveyRoutes from './routes/surveys.js';
import surveyResultsRoutes from './routes/survey-results.js';
import { handleAutoReplies } from './lib/auto-reply-service.js';
import { executeFlow, continueFlowWithInput, continueFlowWithAttachment } from './lib/flow-executor.js';
import { processIncomingWithAgent } from './lib/ai-agent-processor.js';
import supervisorRoutes from './routes/supervisor.js';
import agentModesRoutes from './routes/agent-modes.js';
import { startAgentModesScheduler } from './agent-modes-scheduler.js';

import { initDatabase, createLargeIndexesInBackground } from './init-db.js';
import { executeNotifications } from './scheduler.js';
import { executeCampaignMessages } from './campaign-scheduler.js';
import { executeScheduledMessages } from './scheduled-messages.js';
import { syncTodaysDueBoletos, checkPaymentStatusUpdates } from './asaas-auto-sync.js';
import { executeCRMAutomations } from './crm-automation-scheduler.js';
import { processEmailQueue } from './email-scheduler.js';
import { executeNurturing } from './nurturing-scheduler.js';
import { executeCarteiraReactivation } from './lib/carteira-reactivation.js';
import { executeTaskReminders } from './task-reminder-scheduler.js';
import { runDueRules } from './lib/social-rules.js';
import { runDuePublications } from './lib/social-publish.js';
import { executeSecretaryFollowups } from './secretary-followup-scheduler.js';
import { executeSecretaryDigest } from './secretary-digest-scheduler.js';
import { executeWaitReplyTimeouts } from './wait-reply-scheduler.js';
import { checkInactivityTimeouts } from './lib/ai-agent-processor.js';
import { executeScoreCalculation } from './score-scheduler.js';
import { scanForgottenPunches } from './services/forgotten-punch.js';
import { requestContext } from './request-context.js';
import { rescueUazapiMedia } from './lib/uazapi-media.js';
import { log, logError } from './logger.js';

// dotenv already loaded via 'dotenv/config' import at top

const app = express();
const PORT = process.env.PORT || 3001;
let databaseReady = false;
let databaseInitError = null;

// Add CORS headers to EVERY response (must be absolute first)
app.use((req, res, next) => {
  res.header('Access-Control-Allow-Origin', '*');
  res.header('Access-Control-Allow-Methods', 'GET, POST, PUT, PATCH, DELETE, OPTIONS');
  res.header('Access-Control-Allow-Headers', 'Content-Type, Authorization, X-Requested-With, Accept, Origin, X-Request-Id, Range, x-chunk-index');
  res.header('Access-Control-Expose-Headers', 'Content-Length, Content-Range, Accept-Ranges, Content-Disposition');
  res.header('Access-Control-Max-Age', '86400');
  
  // Handle preflight immediately
  if (req.method === 'OPTIONS') {
    return res.sendStatus(200);
  }
  next();
});

// CORS configuration - belt and suspenders
const corsOptions = {
  origin: '*',
  methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
  allowedHeaders: ['Content-Type', 'Authorization', 'X-Requested-With', 'Accept', 'Origin', 'x-chunk-index'],
  credentials: false,
  optionsSuccessStatus: 200
};

app.use(cors(corsOptions));


app.use(express.json({
  limit: '200mb',
  verify: (req, _res, buf) => {
    // capture raw body for webhook signature verification (Meta etc.)
    if (req.originalUrl && req.originalUrl.startsWith('/api/meta/webhook')) {
      req.rawBody = buf;
    }
  },
}));
app.use(express.urlencoded({ extended: true, limit: '200mb' }));

// Request-scoped context + correlation id for structured logs
app.use((req, res, next) => {
  const startedAt = Date.now();
  const rawHeader = req.headers['x-request-id'];
  const incomingRequestId = Array.isArray(rawHeader) ? rawHeader[0] : rawHeader;
  const requestId = (incomingRequestId && String(incomingRequestId).trim()) || crypto.randomUUID();

  requestContext.run(
    {
      request_id: requestId,
      http_method: req.method,
      http_path: req.originalUrl,
    },
    () => {
      req.requestId = requestId;
      res.setHeader('X-Request-Id', requestId);

      log('info', 'http.request', {
        http_method: req.method,
        http_path: req.originalUrl,
      });

      res.on('finish', () => {
        log('info', 'http.response', {
          http_method: req.method,
          http_path: req.originalUrl,
          status_code: res.statusCode,
          duration_ms: Date.now() - startedAt,
        });
      });

      next();
    }
  );
});

// Serve uploaded files statically with CORS headers
const uploadsDir = path.join(process.cwd(), 'uploads');

// Legacy compatibility: some records still point to /uploads/public/... instead of /api/uploads/public/...
app.get('/uploads/public/:stored/:downloadName', (req, res) => {
  const stored = String(req.params.stored || '');
  const downloadName = String(req.params.downloadName || '');
  const safe = /^[a-zA-Z0-9._-]+$/;

  if (!safe.test(stored) || !safe.test(downloadName)) {
    return res.status(400).json({ error: 'Nome de arquivo inválido' });
  }

  let filePath = path.join(uploadsDir, stored);
  // If stored name not found, try downloadName (records that duplicate the name)
  if (!fs.existsSync(filePath) && downloadName !== stored) {
    filePath = path.join(uploadsDir, downloadName);
  }

  const ext = path.extname(downloadName) || path.extname(stored);
  if (ext) {
    res.type(ext);
  }
  res.setHeader('Content-Disposition', `inline; filename="${downloadName}"`);
  return res.sendFile(filePath, (error) => {
    if (error && !res.headersSent) {
      return res.status(error.statusCode || 404).json({ error: 'Arquivo não encontrado' });
    }
  });
});

app.use('/uploads', (req, res, next) => {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, HEAD, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Range, Content-Type, Authorization');
  res.setHeader('Access-Control-Expose-Headers', 'Content-Length, Content-Range, Accept-Ranges, Content-Disposition');
  res.setHeader('Accept-Ranges', 'bytes');
  res.setHeader('Cross-Origin-Resource-Policy', 'cross-origin');
  
  if (req.method === 'OPTIONS') return res.sendStatus(200);
  next();
}, express.static(uploadsDir, {
  setHeaders: (res, filePath) => {
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Content-Disposition', 'inline');
    const ext = path.extname(filePath).toLowerCase();
    if (ext === '.ogg') res.setHeader('Content-Type', 'audio/ogg');
    else if (ext === '.mp3') res.setHeader('Content-Type', 'audio/mpeg');
    else if (ext === '.m4a') res.setHeader('Content-Type', 'audio/mp4');
    else if (ext === '.wav') res.setHeader('Content-Type', 'audio/wav');
    else if (ext === '.aac') res.setHeader('Content-Type', 'audio/aac');
    else if (ext === '.mp4' || ext === '.m4v') res.setHeader('Content-Type', 'video/mp4');
    else if (ext === '.mov' || ext === '.qt') res.setHeader('Content-Type', 'video/quicktime');
    else if (ext === '.3gp' || ext === '.3gpp') res.setHeader('Content-Type', 'video/3gpp');
    else if (ext === '.ogv') res.setHeader('Content-Type', 'video/ogg');
    else if (ext === '.webm') res.setHeader('Content-Type', 'video/webm');
    else if (ext === '.pdf') res.setHeader('Content-Type', 'application/pdf');
  }
}));

// Fallback for direct /uploads access when static middle-ware is skipped or mis-configured
app.get('/api/uploads/:filename', (req, res, next) => {
  const filename = req.params.filename;
  const filePath = path.join(uploadsDir, filename);

  if (fs.existsSync(filePath)) {
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Content-Disposition', 'inline');
    const ext = path.extname(filename).toLowerCase();
    if (ext === '.pdf') res.setHeader('Content-Type', 'application/pdf');
    else if (ext === '.mp4' || ext === '.m4v') res.setHeader('Content-Type', 'video/mp4');
    else if (ext === '.mov' || ext === '.qt') res.setHeader('Content-Type', 'video/quicktime');
    else if (ext === '.3gp' || ext === '.3gpp') res.setHeader('Content-Type', 'video/3gpp');
    else if (ext === '.ogv') res.setHeader('Content-Type', 'video/ogg');
    else if (ext === '.webm') res.setHeader('Content-Type', 'video/webm');
    return res.sendFile(filePath);
  }

  // Não é um arquivo: pode ser uma rota de uploads (/proxy, /list...)
  next();
});

app.get('/uploads/:filename', (req, res) => {
  const filename = req.params.filename;
  const filePath = path.join(uploadsDir, filename);

  if (fs.existsSync(filePath)) {
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Content-Disposition', 'inline');
    const ext = path.extname(filename).toLowerCase();
    if (ext === '.pdf') res.setHeader('Content-Type', 'application/pdf');
    else if (ext === '.mp4' || ext === '.m4v') res.setHeader('Content-Type', 'video/mp4');
    else if (ext === '.mov' || ext === '.qt') res.setHeader('Content-Type', 'video/quicktime');
    else if (ext === '.3gp' || ext === '.3gpp') res.setHeader('Content-Type', 'video/3gpp');
    else if (ext === '.ogv') res.setHeader('Content-Type', 'video/ogg');
    else if (ext === '.webm') res.setHeader('Content-Type', 'video/webm');
    return res.sendFile(filePath);
  }

  res.status(404).json({ error: 'Arquivo não encontrado' });
});


// ===========================
// Meta Cloud API Webhook (public - no auth)
// ===========================
import { query as dbQuery } from './db.js';

// In-memory buffer for Meta webhook debug
const metaWebhookLog = [];
const MAX_META_LOG = 500;
const META_LOG_PREVIEW_LIMIT = 2500;

function maskMetaValue(value, visibleChars = 6) {
  const normalized = String(value || '');
  if (!normalized) return null;
  if (normalized.length <= visibleChars) return normalized;
  return `${normalized.slice(0, visibleChars)}…${normalized.slice(-visibleChars)}`;
}

function toPreview(value, limit = META_LOG_PREVIEW_LIMIT) {
  if (value == null) return null;

  const serialized = typeof value === 'string'
    ? value
    : (() => {
        try {
          return JSON.stringify(value);
        } catch {
          return '[unserializable]';
        }
      })();

  return serialized.length > limit ? `${serialized.slice(0, limit)}…` : serialized;
}

function getMetaRequestHeaders(req) {
  return {
    user_agent: req.get('user-agent') || null,
    content_type: req.get('content-type') || null,
    x_hub_signature_256: maskMetaValue(req.get('x-hub-signature-256'), 10),
    x_forwarded_for: req.get('x-forwarded-for') || null,
  };
}

function summarizeMetaPayload(body) {
  const entries = Array.isArray(body?.entry) ? body.entry : [];
  const changes = entries.flatMap((entry) => Array.isArray(entry?.changes) ? entry.changes : []);

  return {
    object: body?.object || null,
    entry_count: entries.length,
    entry_ids: entries.map((entry) => entry?.id).filter(Boolean),
    field_names: changes.map((change) => change?.field).filter(Boolean),
    phone_number_ids: changes.map((change) => change?.value?.metadata?.phone_number_id).filter(Boolean),
    has_messages: changes.some((change) => (change?.value?.messages?.length || 0) > 0),
    has_statuses: changes.some((change) => (change?.value?.statuses?.length || 0) > 0),
    message_count: changes.reduce((total, change) => total + (change?.value?.messages?.length || 0), 0),
    status_count: changes.reduce((total, change) => total + (change?.value?.statuses?.length || 0), 0),
  };
}

function logMetaEvent(type, data = {}) {
  metaWebhookLog.unshift({
    type,
    level: data.level || (type.includes('error') || type.includes('rejected') || type.includes('not_found') ? 'error' : 'info'),
    connectionId: data.connection_id || data.connectionId || null,
    requestId: data.request_id || data.requestId || null,
    data,
    timestamp: new Date().toISOString(),
  });

  if (metaWebhookLog.length > MAX_META_LOG) metaWebhookLog.length = MAX_META_LOG;
}

// GET: Meta webhook verification (hub.verify_token challenge)
app.get('/api/meta/webhook', async (req, res) => {
  const mode = req.query['hub.mode'];
  const token = req.query['hub.verify_token'];
  const challenge = req.query['hub.challenge'];
  const verifyContext = {
    request_id: req.requestId || null,
    method: req.method,
    headers: getMetaRequestHeaders(req),
    query: {
      mode: mode || null,
      verify_token: maskMetaValue(token),
      challenge_size: String(challenge || '').length,
    },
  };

  logMetaEvent('verify_request_received', verifyContext);

  if (mode !== 'subscribe' || !token) {
    logMetaEvent('verify_request_rejected', {
      ...verifyContext,
      reason: 'invalid_mode_or_missing_verify_token',
      status_code: 403,
    });
    return res.sendStatus(403);
  }

  try {
    // 1. First check if it matches the global environment variable (Centralized App)
    const globalVerifyToken = process.env.META_WEBHOOK_VERIFY_TOKEN;
    if (globalVerifyToken && token === globalVerifyToken) {
      logMetaEvent('verify_success_global', {
        ...verifyContext,
        connection_id: 'global',
        status_code: 200,
      });
      console.log('[Meta Webhook] Verification successful using global token');
      return res.status(200).send(challenge);
    }

    // 2. Fallback: check individual connections (including leads/pages tokens)
    const result = await dbQuery(
      `SELECT id FROM connections WHERE provider = 'meta' AND meta_webhook_verify_token = $1 
       UNION
       SELECT id FROM meta_pages WHERE kind = 'facebook_page' AND page_access_token = $1 -- unlikely match but added for completeness if page token used as verify
       LIMIT 1`,
      [token]
    );

    if (result.rows.length === 0) {
      // 3. Last fallback: Check if token is explicitly for Leads (Centralized)
      if (process.env.META_LEAD_ADS_VERIFY_TOKEN && token === process.env.META_LEAD_ADS_VERIFY_TOKEN) {
         logMetaEvent('verify_success_leads', { ...verifyContext, connection_id: 'leads_global' });
         return res.status(200).send(challenge);
      }

      logMetaEvent('verify_token_not_found', {
        ...verifyContext,
        reason: 'verify_token_not_found',
        status_code: 403,
      });
      console.log('[Meta Webhook] Verify token not found in env or DB:', token);
      return res.sendStatus(403);
    }

    logMetaEvent('verify_success', {
      ...verifyContext,
      connection_id: result.rows[0].id,
      status_code: 200,
    });
    console.log('[Meta Webhook] Verification successful for connection:', result.rows[0].id);
    return res.status(200).send(challenge);
  } catch (err) {
    logMetaEvent('verify_error', {
      ...verifyContext,
      error: err.message,
      status_code: 500,
    });
    console.error('[Meta Webhook] Verification error:', err.message);
    return res.sendStatus(500);
  }
});

// GET: Meta webhook debug log
app.get('/api/meta/webhook-log', async (req, res) => {
  const rawLimit = parseInt(req.query.limit, 10);
  const limit = Math.min(Math.max(Number.isFinite(rawLimit) ? rawLimit : 200, 1), MAX_META_LOG);
  const connectionId = typeof req.query.connectionId === 'string' && req.query.connectionId.trim()
    ? req.query.connectionId.trim()
    : null;
  const includeUnassigned = req.query.includeUnassigned !== 'false';

  const events = metaWebhookLog
    .filter((entry) => {
      if (!connectionId) return true;
      if (entry.connectionId === connectionId) return true;
      return includeUnassigned && !entry.connectionId;
    })
    .slice(0, limit);

  res.json({ events });
});

app.delete('/api/meta/webhook-log', async (req, res) => {
  const connectionId = typeof req.query.connectionId === 'string' && req.query.connectionId.trim()
    ? req.query.connectionId.trim()
    : null;
  const previousLength = metaWebhookLog.length;

  if (!connectionId) {
    metaWebhookLog.length = 0;
  } else {
    for (let index = metaWebhookLog.length - 1; index >= 0; index -= 1) {
      if (metaWebhookLog[index].connectionId === connectionId) {
        metaWebhookLog.splice(index, 1);
      }
    }
  }

  res.json({ success: true, removed: previousLength - metaWebhookLog.length });
});

// GET: Meta unsupported message types log (filtered view)
app.get('/api/meta/unsupported-log', async (req, res) => {
  const rawLimit = parseInt(req.query.limit, 10);
  const limit = Math.min(Math.max(Number.isFinite(rawLimit) ? rawLimit : 100, 1), MAX_META_LOG);
  const connectionId = typeof req.query.connectionId === 'string' && req.query.connectionId.trim()
    ? req.query.connectionId.trim()
    : null;

  const events = metaWebhookLog
    .filter((entry) => {
      if (entry.event !== 'unsupported_message_type') return false;
      if (connectionId && entry.connectionId !== connectionId) return false;
      return true;
    })
    .slice(0, limit);

  res.json({ events, total: events.length });
});

// POST: Meta webhook incoming messages
app.post('/api/meta/webhook', async (req, res) => {
  const body = req.body;
  const payloadSummary = summarizeMetaPayload(body);

  logMetaEvent('delivery_request_received', {
    request_id: req.requestId || null,
    method: req.method,
    headers: getMetaRequestHeaders(req),
    payload_summary: payloadSummary,
    body_preview: toPreview(body),
  });

  // Always respond 200 immediately to Meta
  res.sendStatus(200);
  logMetaEvent('delivery_acknowledged', {
    request_id: req.requestId || null,
    method: req.method,
    status_code: 200,
    payload_summary: payloadSummary,
  });

  try {
    logMetaEvent('received', {
      request_id: req.requestId || null,
      object: body?.object,
      entry_count: body?.entry?.length,
      entry_ids: body?.entry?.map(e => e.id),
      has_messages: body?.entry?.some(e => e.changes?.some(c => c.value?.messages?.length > 0)),
      has_statuses: body?.entry?.some(e => e.changes?.some(c => c.value?.statuses?.length > 0)),
      raw_fields: body?.entry?.flatMap(e => (e.changes || []).map(c => c.field)),
    });

    // Detailed logging for debugging
    console.log('[Meta Webhook] Received payload:', JSON.stringify({
      object: body?.object,
      entry_count: body?.entry?.length,
      entry_ids: body?.entry?.map(e => e.id),
    }));

    // Avisos de Página (leads e Messenger) e do Instagram (direct).
    if (body?.object === 'page' || body?.object === 'instagram') {
      if (!validMetaSignature(req)) {
        logMetaEvent('ignored', { request_id: req.requestId || null, reason: 'invalid_signature', object: body.object });
        return;
      }
      const leads = body.object === 'page' ? (await handlePageWebhook(body)).handled : 0;
      const inbox = await handleInboxWebhook(body);
      const comments = await handleCommentsWebhook(body);
      logMetaEvent('page_processed', { request_id: req.requestId || null, object: body.object, leads, messages: inbox.saved, comments: comments.saved, auto_replies: comments.auto });
      return;
    }

    if (!body?.object || body.object !== 'whatsapp_business_account') {
      logMetaEvent('ignored', {
        request_id: req.requestId || null,
        reason: 'not_whatsapp_business_account',
        object: body?.object,
      });
      console.log('[Meta Webhook] Ignored: object is not whatsapp_business_account:', body?.object);
      return;
    }

    for (const entry of (body.entry || [])) {
      const wabaId = entry.id; // This is the WABA ID from Meta
      
      for (const change of (entry.changes || [])) {
        // message_echoes chega aqui, mas o eco é descartado mais abaixo para não duplicar mensagens
        if (change.field !== 'messages' && change.field !== 'message_echoes') {
          logMetaEvent('change_ignored', {
            request_id: req.requestId || null,
            waba_id: wabaId,
            field: change?.field || null,
            reason: 'field_not_messages',
          });
          continue;
        }
        const value = change.value;
        if (!value) {
          logMetaEvent('change_ignored', {
            request_id: req.requestId || null,
            waba_id: wabaId,
            field: change?.field || null,
            reason: 'empty_change_value',
          });
          continue;
        }

        const phoneNumberId = value.metadata?.phone_number_id;
        const displayPhone = value.metadata?.display_phone_number;
        let connectionMatchStrategy = 'meta_phone_number_id';

        logMetaEvent('change_received', {
          request_id: req.requestId || null,
          waba_id: wabaId,
          phone_number_id: phoneNumberId,
          display_phone: displayPhone,
          message_count: value.messages?.length || 0,
          status_count: value.statuses?.length || 0,
        });
        
        console.log('[Meta Webhook] Processing change:', JSON.stringify({
          waba_id: wabaId,
          phone_number_id: phoneNumberId,
          display_phone: displayPhone,
          messages_count: value.messages?.length || 0,
          statuses_count: value.statuses?.length || 0,
          contacts: value.contacts?.map(c => ({ name: c.profile?.name, wa_id: c.wa_id })),
        }));

        if (!phoneNumberId) {
          logMetaEvent('change_ignored', {
            request_id: req.requestId || null,
            waba_id: wabaId,
            display_phone: displayPhone,
            reason: 'missing_phone_number_id',
          });
          console.log('[Meta Webhook] No phone_number_id in metadata, skipping');
          continue;
        }

        // Find the connection - try by phone_number_id first, then fallback to waba_id
        let connResult = await dbQuery(
          `SELECT c.*, COALESCE(c.organization_id, om.organization_id) AS organization_id
             FROM connections c
             LEFT JOIN organization_members om ON om.user_id = c.user_id
            WHERE c.provider = 'meta' AND c.meta_phone_number_id = $1
            LIMIT 1`,
          [phoneNumberId]
        );
        
        // Fallback: match by WABA ID if phone_number_id doesn't match
        if (connResult.rows.length === 0 && wabaId) {
          connectionMatchStrategy = 'meta_waba_id';
          console.log('[Meta Webhook] No match by phone_number_id, trying waba_id:', wabaId);
          connResult = await dbQuery(
            `SELECT c.*, COALESCE(c.organization_id, om.organization_id) AS organization_id
               FROM connections c
               LEFT JOIN organization_members om ON om.user_id = c.user_id
              WHERE c.provider = 'meta' AND c.meta_waba_id = $1
              LIMIT 1`,
            [wabaId]
          );
          
          // Auto-update the phone_number_id if we found by waba_id
          if (connResult.rows.length > 0) {
            logMetaEvent('connection_identifiers_synced', {
              request_id: req.requestId || null,
              connection_id: connResult.rows[0].id,
              match_strategy: connectionMatchStrategy,
              previous_phone_number_id: connResult.rows[0].meta_phone_number_id || null,
              phone_number_id: phoneNumberId,
              waba_id: wabaId,
            });
            console.log('[Meta Webhook] Found by waba_id! Auto-updating meta_phone_number_id from', connResult.rows[0].meta_phone_number_id, 'to', phoneNumberId);
            await dbQuery(
              `UPDATE connections SET meta_phone_number_id = $1 WHERE id = $2`,
              [phoneNumberId, connResult.rows[0].id]
            );
          }
        }

        // Last resort: if only one meta connection exists, use it
        if (connResult.rows.length === 0) {
          connectionMatchStrategy = 'single_meta_connection';
          console.log('[Meta Webhook] No match by phone_number_id or waba_id, trying single meta connection fallback');
          connResult = await dbQuery(
            `SELECT c.*, COALESCE(c.organization_id, om.organization_id) AS organization_id
               FROM connections c
               LEFT JOIN organization_members om ON om.user_id = c.user_id
              WHERE c.provider = 'meta'
              LIMIT 2`
          );
          if (connResult.rows.length === 1) {
            logMetaEvent('connection_identifiers_synced', {
              request_id: req.requestId || null,
              connection_id: connResult.rows[0].id,
              match_strategy: connectionMatchStrategy,
              previous_phone_number_id: connResult.rows[0].meta_phone_number_id || null,
              phone_number_id: phoneNumberId,
              waba_id: wabaId,
            });
            console.log('[Meta Webhook] Single meta connection found, auto-updating phone_number_id and waba_id');
            await dbQuery(
              `UPDATE connections SET meta_phone_number_id = $1, meta_waba_id = COALESCE(meta_waba_id, $2) WHERE id = $3`,
              [phoneNumberId, wabaId, connResult.rows[0].id]
            );
          } else {
            logMetaEvent('connection_not_found', { phone_number_id: phoneNumberId, waba_id: wabaId, meta_connections_count: connResult.rows.length });
            console.log('[Meta Webhook] Cannot determine connection. Found', connResult.rows.length, 'meta connections. phone_number_id:', phoneNumberId, 'waba_id:', wabaId);
            continue;
          }
        }

        const connection = connResult.rows[0];
        logMetaEvent('connection_matched', {
          request_id: req.requestId || null,
          connection_id: connection.id,
          match_strategy: connectionMatchStrategy,
          phone_number_id: phoneNumberId,
          waba_id: wabaId,
          display_phone: displayPhone,
        });

        // Process incoming messages
        for (const message of (value.messages || [])) {
          try {
            const from = message.from; // sender phone
            
            // Skip outbound echoes (messages sent by us) to avoid duplicates
            if (change.field === 'message_echoes') {
              console.log(`[Meta Webhook] Echo received for message ${message.id}, skipping inbound processing`);
              continue;
            }

            const msgType = message.type;
            let content = '';
            let mediaUrl = null;
            let effectiveType = msgType;

            switch (msgType) {
              case 'text':
                content = message.text?.body || '';
                break;
              case 'image':
                content = message.image?.caption || '[Imagem]';
                mediaUrl = message.image?.id;
                break;
              case 'video':
                content = message.video?.caption || '[Vídeo]';
                mediaUrl = message.video?.id;
                break;
              case 'audio':
                content = '[Áudio]';
                mediaUrl = message.audio?.id;
                break;
              case 'document':
                content = message.document?.caption || message.document?.filename || '[Documento]';
                mediaUrl = message.document?.id;
                break;
              case 'sticker':
                content = '[Sticker]';
                mediaUrl = message.sticker?.id;
                break;
              case 'location':
                content = `[Localização: ${message.location?.latitude}, ${message.location?.longitude}]`;
                break;
              case 'contacts': {
                const sharedContact = message.contacts?.[0];
                const sharedContactPhone = (sharedContact?.phones?.[0]?.wa_id || sharedContact?.phones?.[0]?.phone || '').replace(/\D/g, '');
                content = JSON.stringify({
                  contactName: sharedContact?.name?.formatted_name || '',
                  contactPhone: sharedContactPhone,
                });
                effectiveType = 'contact';
                break;
              }
              case 'reaction':
                content = message.reaction?.emoji || '👍';
                break;
              case 'interactive':
                // Replies to template buttons / list messages
                content = message.interactive?.button_reply?.title
                  || message.interactive?.list_reply?.title
                  || message.interactive?.list_reply?.description
                  || message.interactive?.nfm_reply?.body;
                if (!content) {
                  // Formato de 'interactive' não coberto pelos campos acima (ex.: catalog/product,
                  // location_request, cta_url). Logamos bruto para mapear o formato real.
                  console.warn('[Meta Webhook] interactive sem campos conhecidos, payload bruto:', JSON.stringify(message.interactive || {}));
                  content = JSON.stringify(message.interactive || {});
                }
                effectiveType = 'text';
                break;
              case 'button':
                // Quick-reply button responses
                content = message.button?.text || message.button?.payload || '[Botão]';
                effectiveType = 'text';
                break;
              case 'order':
                content = `[Pedido: ${message.order?.product_items?.length || 0} itens]`;
                break;
              default:
                content = `[${msgType}]`;
                // Log full payload for unsupported types so we can diagnose what Meta sent
                logMetaEvent('unsupported_message_type', {
                  request_id: req.requestId || null,
                  connection_id: connection.id,
                  from: message.from,
                  message_id: message.id,
                  type: msgType,
                  raw_message: JSON.parse(JSON.stringify(message)),
                });
                console.warn(`[Meta Webhook] UNSUPPORTED message type "${msgType}" from ${message.from}. Full payload:`, JSON.stringify(message));
            }

            // Persist a stable internal URL by Meta media id.
            // This avoids 404s when temporary lookaside URLs expire or local files are missing.
            let finalMediaUrl = mediaUrl ? `/api/uploads/meta/${mediaUrl}` : null;
            let mediaMimetype = null;
            if (mediaUrl && connection.meta_token) {
              try {
                const mediaInfoRes = await fetch(`https://graph.facebook.com/v21.0/${mediaUrl}`, {
                  headers: { Authorization: `Bearer ${connection.meta_token}` }
                });
                if (mediaInfoRes.ok) {
                  const mediaInfo = await mediaInfoRes.json();
                  mediaMimetype = mediaInfo.mime_type || null;
                  console.log(`[Meta Webhook] Media linked by id: ${mediaUrl} (${mediaMimetype || 'mime desconhecido'})`);
                } else {
                  console.error(`[Meta Webhook] Media info lookup failed: ${mediaInfoRes.status}`);
                }
              } catch (mediaErr) {
                console.error('[Meta Webhook] Media download error:', mediaErr.message);
              }
            }

            // Normalize phone
            const normalizedPhone = from.replace(/\D/g, '');
            const contactName = value.contacts?.[0]?.profile?.name || normalizedPhone;
            const remoteJid = `${normalizedPhone}@s.whatsapp.net`;

            // Find or create conversation (using conversations table with contact_phone/remote_jid)
            let convResult = await dbQuery(
              `SELECT id FROM conversations
               WHERE connection_id = $1
                 AND COALESCE(is_group, false) = false
                 AND (contact_phone = ANY($2::text[]) OR remote_jid = ANY($3::text[]))
               ORDER BY last_message_at DESC NULLS LAST
               LIMIT 1`,
              // Mesmo contato pode estar salvo com/sem 55 e com/sem o 9º dígito
              // (a Meta envia sem o 9; templates/campanhas salvavam com o 9).
              [connection.id, phoneVariants(normalizedPhone), phoneVariants(normalizedPhone).map((v) => `${v}@s.whatsapp.net`)]
            );

            if (convResult.rows.length === 0) {
              convResult = await dbQuery(
                `INSERT INTO conversations 
                  (connection_id, remote_jid, contact_phone, contact_name, is_archived, unread_count, attendance_status, created_at, updated_at, last_message_at)
                 VALUES ($1, $2, $3, $4, false, 0, 'waiting', NOW(), NOW(), NOW())
                 RETURNING id`,
                [connection.id, remoteJid, normalizedPhone, contactName]
              );
            }
            const conversationId = convResult.rows[0].id;

            // Save message to chat_messages (matching the schema used by the chat system)
            const messageId = message.id || `meta_${Date.now()}_${Math.random().toString(36).substr(2, 9)}`;
            await dbQuery(
              `INSERT INTO chat_messages 
                (conversation_id, message_id, from_me, content, message_type, media_url, media_mimetype, sender_name, sender_phone, status, timestamp)
               VALUES ($1, $2, false, $3, $4, $5, $6, $7, $8, 'received', NOW())
               ON CONFLICT (message_id) WHERE message_id IS NOT NULL AND message_id NOT LIKE 'temp_%' DO NOTHING`,
              [conversationId, messageId, content, effectiveType, finalMediaUrl, mediaMimetype, contactName, normalizedPhone]
            );

            // Update conversation
            await dbQuery(
              `UPDATE conversations SET last_message_at = NOW(), unread_count = unread_count + 1, updated_at = NOW(), 
               contact_name = COALESCE(NULLIF(contact_name, ''), $2)
               WHERE id = $1`,
              [conversationId, contactName]
            );

            // If conversation was finished, reopen to waiting
            await dbQuery(
              `UPDATE conversations SET attendance_status = 'waiting' 
               WHERE id = $1 AND attendance_status = 'finished'`,
              [conversationId]
            );

            logMetaEvent('message_saved', {
              request_id: req.requestId || null,
              connection_id: connection.id,
              type: msgType,
              effectiveType,
              from: normalizedPhone,
              conversationId,
              messageId,
            });
            console.log(`[Meta Webhook] Message saved: ${msgType} (as ${effectiveType}) from ${normalizedPhone} in conversation ${conversationId}`);

            const seoMessage = {
              content,
              message_type: effectiveType,
              from_me: false,
              sender_name: contactName,
              sender_phone: normalizedPhone,
            };
            detectSalesSeoLead(connection.id, conversationId, seoMessage, true).catch((err) => {
              console.error('[Meta Webhook] Sales SEO detection error:', err.message);
            });
            updateSalesSeoEvolution(conversationId, seoMessage).catch(() => {});

            if (connection.organization_id) {
              (async () => {
                try {
                  const convInfo = await dbQuery(
                    `SELECT is_muted, COALESCE(is_group, false) AS is_group, group_name, contact_name, contact_phone
                     FROM conversations WHERE id = $1`,
                    [conversationId]
                  );
                  const conv = convInfo.rows[0];
                  if (!conv || conv.is_muted) return;

                  const titleName = conv.contact_name || conv.contact_phone || contactName || 'Nova mensagem';
                  let preview = '';
                  if (effectiveType === 'text') preview = String(content || '').slice(0, 120);
                  else if (effectiveType === 'image') preview = '📷 Foto';
                  else if (effectiveType === 'audio') preview = '🎤 Áudio';
                  else if (effectiveType === 'video') preview = '🎥 Vídeo';
                  else if (effectiveType === 'document') preview = '📎 Documento';
                  else preview = 'Nova mensagem';

                  await sendPushToOrgUsers(connection.organization_id, {
                    title: titleName,
                    body: preview,
                    url: `/chat?conversation=${conversationId}`,
                    tag: `conv-${conversationId}`,
                    connectionId: connection.id,
                    data: { conversation_id: conversationId, type: 'new_message', is_group: !!conv.is_group },
                  });
                } catch (pushErr) {
                  console.error('[Meta Webhook] push notify error:', pushErr.message);
                }
              })();
            }

            handleAutoReplies(connection, remoteJid, content).catch(err => {
              console.error('[Meta] Auto-reply error:', err.message);
            });

            // === Continue/trigger flows for Meta inbound messages ===
            // Only for text-like content (text, interactive replies, button responses)
            if ((effectiveType === 'text' || msgType === 'text') && content) {
              (async () => {
                try {
                  let flowHandled = false;
                  // 1) Continue active flow session if any
                  const activeSess = await dbQuery(
                    `SELECT id, flow_id, current_node_id FROM flow_sessions
                     WHERE conversation_id = $1 AND is_active = true LIMIT 1`,
                    [conversationId]
                  );
                  if (activeSess.rows.length > 0) {
                    console.log('[Meta][Flow] Continuing active flow session for conversation', conversationId);
                    const r = await continueFlowWithInput(conversationId, content);
                    console.log('[Meta][Flow] continueFlowWithInput result:', JSON.stringify(r));
                    flowHandled = !!r?.success;
                  }

                  // 2) No active session - check keyword-triggered flows
                  if (!flowHandled && connection.organization_id) {
                    const flowsRes = await dbQuery(
                      `SELECT id, name, trigger_keywords FROM flows
                       WHERE organization_id = $1 AND is_active = true
                         AND trigger_keywords IS NOT NULL AND array_length(trigger_keywords, 1) > 0`,
                      [connection.organization_id]
                    );
                    const lc = String(content).trim().toLowerCase();
                    for (const flow of flowsRes.rows) {
                      const kws = (flow.trigger_keywords || []).map(k => String(k).trim().toLowerCase()).filter(Boolean);
                      if (kws.some(k => lc === k || lc.includes(k))) {
                        console.log(`[Meta][Flow] Keyword match -> triggering flow ${flow.id} (${flow.name})`);
                        await executeFlow(flow.id, conversationId, 'start');
                        flowHandled = true;
                        break;
                      }
                    }
                  }

                  if (!flowHandled) {
                    processIncomingWithAgent({
                      connection,
                      conversationId,
                      contactPhone: normalizedPhone,
                      contactName,
                      messageContent: content,
                      messageType: effectiveType,
                      mediaUrl: finalMediaUrl || null,
                      mediaMimetype: mediaMimetype || null,
                      mediaFilename: msgType === 'document' ? message.document?.filename || null : null,
                    }).then(result => {
                      if (result.handled) {
                        console.log('[Meta] AI Agent handled message, agent:', result.agentId, 'type:', effectiveType);
                      }
                    }).catch(err => {
                      console.error('[Meta] AI Agent processing error:', err.message);
                    });
                  }
                } catch (flowErr) {
                  console.error('[Meta][Flow/AI] Error continuing flow or processing AI:', flowErr.message);
                }
              })();
            } else if (effectiveType !== 'text') {
              continueFlowWithAttachment(conversationId, effectiveType, content).catch((err) => {
                console.error('[Meta][Flow] Error continuing flow with attachment:', err.message);
              });
            }
          } catch (msgErr) {
            logMetaEvent('message_error', {
              request_id: req.requestId || null,
              connection_id: connection.id,
              error: msgErr.message,
              from: message?.from,
            });
            console.error('[Meta Webhook] Error processing message:', msgErr.message);
          }
        }

        // Process status updates
        for (const status of (value.statuses || [])) {
          try {
            const wamid = status.id;
            const statusValue = status.status; // sent, delivered, read, failed
            logMetaEvent('status_received', {
              request_id: req.requestId || null,
              connection_id: connection.id,
              message_id: wamid,
              status: statusValue,
              recipient_id: status.recipient_id || null,
            });
            
            if (statusValue === 'read') {
              await dbQuery(
                `UPDATE chat_messages SET status = 'read' WHERE message_id = $1 AND status != 'read'`,
                [wamid]
              );
            } else if (statusValue === 'delivered') {
              await dbQuery(
                `UPDATE chat_messages SET status = 'delivered' WHERE message_id = $1 AND status = 'sent'`,
                [wamid]
              );
            } else if (statusValue === 'sent') {
              await dbQuery(
                `UPDATE chat_messages SET status = 'sent' WHERE message_id = $1 AND status = 'pending'`,
                [wamid]
              );
            } else if (statusValue === 'failed') {
              // The synchronous /messages call only confirms Meta *accepted* the request;
              // real delivery failures (24h window closed, template rejected, number not
              // on WhatsApp, etc.) arrive later as this async "failed" status. Without this
              // branch a campaign shows as 100% sent while every message actually bounced.
              const metaErrors = Array.isArray(status.errors) ? status.errors : [];
              const errorMsg = metaErrors
                .map((e) => e.error_data?.details || e.title || e.message)
                .filter(Boolean)
                .join('; ') || 'Falha na entrega (Meta)';

              logMetaEvent('status_failed_detail', {
                request_id: req.requestId || null,
                connection_id: connection.id,
                message_id: wamid,
                errors: metaErrors,
              });

              await dbQuery(
                `UPDATE chat_messages SET status = 'failed', error_message = $2 WHERE message_id = $1`,
                [wamid, errorMsg]
              );

              const campaignMsg = await dbQuery(
                `UPDATE campaign_messages
                 SET status = 'failed', error_message = $2
                 WHERE whatsapp_message_id = $1 AND status = 'sent'
                 RETURNING campaign_id`,
                [wamid, errorMsg]
              );
              for (const row of campaignMsg.rows) {
                await dbQuery(
                  `UPDATE campaigns
                   SET sent_count = GREATEST(sent_count - 1, 0), failed_count = failed_count + 1, updated_at = NOW()
                   WHERE id = $1`,
                  [row.campaign_id]
                );
              }
            }
          } catch (statusErr) {
            logMetaEvent('status_error', {
              request_id: req.requestId || null,
              connection_id: connection.id,
              error: statusErr.message,
              status: status?.status || null,
              message_id: status?.id || null,
            });
            console.error('[Meta Webhook] Error processing status:', statusErr.message);
          }
        }
      }
    }
  } catch (error) {
    logMetaEvent('delivery_processing_error', {
      request_id: req.requestId || null,
      error: error.message,
      body_preview: toPreview(body),
    });
    console.error('[Meta Webhook] General error:', error.message);
  }
});

// Routes
app.use('/api/auth', authRoutes);
app.use('/api/connections', connectionsRoutes);
app.use('/api/messages', messagesRoutes);
app.use('/api/contacts', contactsRoutes);
app.use('/api/campaigns', campaignsRoutes);
app.use('/api/surveys', surveyRoutes);
app.use('/api/survey-results', surveyResultsRoutes);
app.use('/api/organizations', organizationsRoutes);
app.use('/api/asaas', asaasRoutes);
// Mount promoter-access early so its public routes (e.g. /api/public/networks)
// are not swallowed by adminRoutes' authenticate middleware at /api/public.
app.use('/api', promoterAccessRoutes);
app.use('/api/admin', adminRoutes);
// Mount admin routes also at /api/public for public endpoints (pre-register, branding)
app.use('/api/public', adminRoutes);
app.use('/api/uploads', uploadsRoutes);
app.use('/api/notifications', notificationsRoutes);
app.use('/api/evolution', evolutionRoutes);
app.use('/api/wapi', wapiRoutes);
app.use('/api/uazapi', uazapiRoutes);
app.use('/api/chat', chatRoutes);
app.use('/api/quick-replies', quickRepliesRoutes);
app.use('/api/chatbots', chatbotsRoutes);
app.use('/api/departments', departmentsRoutes);
app.use('/api/flows', flowsRoutes);
app.use('/api/api-tokens', apiTokensRoutes);
app.use('/api/mcp', mcpRoutes);
app.use('/api/crm/carteira', crmCarteiraRoutes);
app.use('/api/crm', crmRoutes);
app.use('/api/crm/automation', crmAutomationRoutes);
app.use('/api/email', emailRoutes);
app.use('/api/google-calendar', googleCalendarRoutes);
app.use('/api/billing-queue', billingQueueRoutes);
app.use('/api/transcribe-audio', transcribeRoutes);
app.use('/api/ai-agents', aiAgentsRoutes);
app.use('/api/external-forms', externalFormsRoutes);
app.use('/api/lead-distribution', leadDistributionRoutes);
app.use('/api/lead-webhooks', leadWebhooksRoutes);
app.use('/api/lead-scoring', leadScoringRoutes);
app.use('/api/instagram-automation', instagramAutomationRoutes);
app.use('/api/social-comments', socialCommentsRoutes);
app.use('/api/conversation-summary', conversationSummaryRoutes);
app.use('/api/nurturing', nurturingRoutes);
app.use('/api/ctwa', ctwaAnalyticsRoutes);
app.use('/api/group-secretary', groupSecretaryRoutes);
app.use('/api/ghost', ghostRoutes);
app.use('/api/projects', projectsRoutes);
app.use('/api/dev-workspace', devWorkspaceRoutes);
app.use('/api/push', pushRoutes);
app.use('/api/task-boards', taskBoardsRoutes);
app.use('/api/task-portal', taskPortalRoutes);
app.use('/api/social-posts', socialPostsRoutes);
app.use('/api/lead-gleego', leadGleegoRoutes);
app.use('/api/global-agents', globalAgentsRoutes);
app.use('/api/meta/oauth', metaOauthRoutes);
app.use('/api/meta', metaTemplatesRoutes);
app.use('/api/meta/admin', metaAdminRoutes);
app.use('/api/health', healthRoutes);
app.use('/api/meta/lead-ads', metaLeadAdsRoutes);
app.use('/api/meta/webhook', metaWebhookRouter);
app.use('/api/doc-signatures', docSignaturesRoutes);
app.use('/api/telehealth', telehealthRoutes);
app.use('/api/sales-seo', salesSeoRoutes);
app.use('/api/link-preview', linkPreviewRoutes);
app.use('/api/supervisor', supervisorRoutes);
app.use('/api/agent-modes', agentModesRoutes);

app.use('/api/rh', rhRoutes);
app.use('/api/rh/app-templates', appAccessTemplatesRoutes);
app.use('/api/rh/kiosk', rhKioskRoutes);
app.use('/api/rh', rhManagementRoutes);
app.use('/api/rh/payroll-export', rhPayrollExportRoutes);
app.use('/api/rh/deductions', rhDeductionsRoutes);
app.use('/api/rh/denuncias', rhWhistleblowerRoutes);
app.use('/api/rh/document-library', rhDocumentLibraryRoutes);
app.use('/api/denuncias-public', rhWhistleblowerPublicRoutes);
app.use('/api/timeclock', timeclockRoutes);
app.use('/api/manager', managerRoutes);
app.use('/api/companies', companiesRoutes);
app.use('/api/holding', holdingRoutes);
app.use('/api/promotor', promotorRoutes);
app.use('/api/merchandising', merchandisingRoutes);
app.use('/api/merch', merchRoutesRoutes);
app.use('/api/access-control', accessControlRoutes);
app.use('/api/price-research', priceResearchRoutes);
app.use('/api/merch-analytics', merchAnalyticsRoutes);
app.use('/api/merch/brand-checklists', merchChecklistsRoutes);
app.use('/api/anatriello-ai', anatrielloAiRoutes);
app.use('/api/promoter-validations', promoterValidationsRoutes);
app.use('/api/pdv-blocks', pdvBlocksRoutes);
app.use('/api/network-portal', networkPortalRoutes);
app.use('/api', agencyNetworkRequestsRoutes);
// promoterAccessRoutes already mounted above (before /api/public)
// SmartRoute AI — public (tracking, webhook) BEFORE admin auth; driver BEFORE admin
app.use('/api/smartroute-public', smartroutePublicRoutes);
app.use('/api/smartroute/driver', smartrouteDriverRoutes);
app.use('/api/smartroute/ai', smartrouteAIRoutes);
app.use('/api/smartroute/reports', smartrouteReportsRoutes);
app.use('/api/smartroute/ops', smartrouteOpsRoutes);
app.use('/api/smartroute/planner', smartroutePlannerRoutes);
app.use('/api/smartroute', smartrouteRoutes);


app.use('/api/promoter-leaves', promoterLeavesRoutes);
app.use('/api/access-control-dashboard', accessControlDashboardRoutes);
app.use('/api/app-logs', appLogsRoutes);

app.get('/health', (req, res) => {
  res.json({
    status: 'ok',
    databaseReady,
    databaseInitError,
    timestamp: new Date().toISOString(),
  });
});

app.get('/api/health', (req, res) => {
  res.json({ status: 'ok', modo_teste: isTestMode, timestamp: new Date().toISOString() });
});

// Database connectivity diagnostic (no secrets exposed)
app.get('/api/health/db', async (req, res) => {
  const raw = process.env.DATABASE_URL || '';
  let host = null;
  let port = null;
  let database = null;
  try {
    const m = raw.match(/^postgres(?:ql)?:\/\/[^:]+:.+@([^:]+):(\d+)\/([^?]+)/);
    if (m) {
      host = m[1];
      port = Number(m[2]);
      database = m[3];
    }
  } catch { /* ignore */ }

  try {
    const r = await dbQuery('SELECT NOW() as now, current_database() as db');
    return res.json({
      status: 'ok',
      host,
      port,
      database: database || r.rows[0]?.db,
      server_time: r.rows[0]?.now,
      ssl: /sslmode=disable/i.test(raw) ? 'disabled' : 'relaxed',
    });
  } catch (error) {
    return res.status(503).json({
      status: 'error',
      host,
      port,
      database,
      code: error?.code || null,
      message: error?.message || 'Erro desconhecido',
    });
  }
});


// Diagnostic endpoint to check Google Calendar env vars
app.get('/api/debug/google-config', (req, res) => {
  const redirectUri = process.env.GOOGLE_REDIRECT_URI;
  const frontendUrl = process.env.FRONTEND_URL;
  const clientId = process.env.GOOGLE_CLIENT_ID;
  res.json({
    GOOGLE_CLIENT_ID: clientId ? `${clientId.substring(0, 15)}...` : 'NOT SET',
    GOOGLE_REDIRECT_URI: redirectUri || 'NOT SET (will use localhost fallback)',
    FRONTEND_URL: frontendUrl || 'NOT SET (will use localhost fallback)',
  });
});

// Global error handler with CORS headers
app.use((err, req, res, next) => {
  if (req.originalUrl?.startsWith('/api/meta/webhook')) {
    logMetaEvent('delivery_parse_error', {
      request_id: req.requestId || null,
      method: req.method,
      headers: getMetaRequestHeaders(req),
      status_code: err?.status || 500,
      error: err?.message || 'Unknown Meta webhook error',
      body_preview: toPreview(req.body),
    });
  }

  logError('http.unhandled_error', err, {
    status_code: err?.status || 500,
  });
  
  // Ensure CORS headers are set even on errors
  res.header('Access-Control-Allow-Origin', '*');
  res.header('Access-Control-Allow-Methods', 'GET, POST, PUT, PATCH, DELETE, OPTIONS');
  res.header('Access-Control-Allow-Headers', 'Content-Type, Authorization, X-Requested-With, Accept, Origin');
  
  res.status(err.status || 500).json({
    error: err.message || 'Internal Server Error',
    requestId: req.requestId || null,
  });
});

// Start the HTTP server immediately, then initialize the database in the background.
// This prevents deploy-time 502 responses (and EasyPanel SIGTERM) while long migrations run.
// Cron jobs only start AFTER init succeeds.
app.get('/ready', (req, res) => {
  res.status(databaseReady ? 200 : 503).json({ ready: databaseReady });
});

const server = app.listen(PORT, () => {
  setInternalApiBase(`http://127.0.0.1:${server.address().port}`);
  console.log(`🚀 Whatsale API listening on port ${PORT} (db init running in background)`);
});

// Se o banco ainda estiver subindo (ou reiniciando) na hora do deploy, tenta de novo em vez de
// ficar no ar pela metade até alguém reiniciar. As etapas são repetíveis (IF NOT EXISTS).
const DB_INIT_MAX_ATTEMPTS = 20;
async function initDatabaseWithRetry() {
  for (let attempt = 1; ; attempt++) {
    const ok = await initDatabase();
    if (ok || attempt >= DB_INIT_MAX_ATTEMPTS) {
      if (ok) databaseInitError = null;
      return ok;
    }
    const waitMs = Math.min(5000 * attempt, 30000);
    databaseInitError = `Database initialization failed (attempt ${attempt}); retrying`;
    console.error(`⏳ Database initialization attempt ${attempt} failed. Retrying in ${waitMs / 1000}s...`);
    await new Promise((resolve) => setTimeout(resolve, waitMs));
  }
}

initDatabaseWithRetry().then((ok) => {
  if (!ok) {
    databaseInitError = 'Database initialization failed in a critical step';
    console.error('🛑 Database initialization failed (critical step). API remains online in degraded mode.');
    return;
  }

  databaseReady = true;
  void createLargeIndexesInBackground();
  if (isTestMode) {
    console.log('🧪 [MODO TESTE] banco pronto; agendadores NÃO iniciados');
    return;
  }
  console.log('✅ Database ready — starting schedulers');
  (() => {

    // Agent Modes scheduler (Copilot/AutoReply window + expiration)
    try { startAgentModesScheduler(); } catch (e) { console.error('agent-modes scheduler error', e); }

    // Schedule billing notifications - runs every hour to check rules with matching send_time
    // Each rule has its own send_time, the scheduler only executes rules matching current hour
    cron.schedule('0 * * * *', async () => {
      console.log('⏰ [CRON] Hourly notification check triggered at', new Date().toISOString());
      try {
        await executeNotifications();
      } catch (error) {
        console.error('⏰ [CRON] Error executing notifications:', error);
      }
    }, {
      timezone: 'America/Sao_Paulo'
    });

    // Schedule campaign messages - runs every 30 seconds to check for pending messages
    cron.schedule('*/30 * * * * *', async () => {
      try {
        await executeCampaignMessages();
      } catch (error) {
        console.error('📤 [CRON] Error executing campaign messages:', error);
      }
    }, {
      timezone: 'America/Sao_Paulo'
    });

    // Schedule message sender - runs every minute to check for due scheduled messages
    cron.schedule('* * * * *', async () => {
      try {
        await executeScheduledMessages();
      } catch (error) {
        console.error('📅 [CRON] Error executing scheduled messages:', error);
      }
    }, {
      timezone: 'America/Sao_Paulo'
    });

    // ============================================
    // ASAAS AUTO-SYNC JOBS
    // ============================================

    // 02:00 AM - Sync today's due boletos from Asaas
    // This ensures all boletos that are due TODAY are in the local DB
    // before the notification rules run
    cron.schedule('0 2 * * *', async () => {
      console.log('🌙 [CRON] 2AM Asaas auto-sync triggered at', new Date().toISOString());
      try {
        await syncTodaysDueBoletos();
      } catch (error) {
        console.error('🌙 [CRON] Error in 2AM Asaas sync:', error);
      }
    }, {
      timezone: 'America/Sao_Paulo'
    });

    // 08:00 AM - Check payment status updates
    // This verifies if any PENDING/OVERDUE payments have been paid
    // and updates their status (catches missed webhooks)
    cron.schedule('0 8 * * *', async () => {
      console.log('☀️ [CRON] 8AM Asaas status check triggered at', new Date().toISOString());
      try {
        await checkPaymentStatusUpdates();
      } catch (error) {
        console.error('☀️ [CRON] Error in 8AM status check:', error);
      }
    }, {
      timezone: 'America/Sao_Paulo'
    });

    // ============================================
    // CRM FUNNEL AUTOMATION
    // ============================================

    // Schedule CRM automations - runs every 2 minutes to process flows and timeouts
    cron.schedule('*/2 * * * *', async () => {
      try {
        await executeCRMAutomations();
      } catch (error) {
        console.error('🤖 [CRON] Error executing CRM automations:', error);
      }
    }, {
      timezone: 'America/Sao_Paulo'
    });

    // ============================================
    // EMAIL QUEUE PROCESSOR
    // ============================================

    // Schedule email queue processing - runs every minute
    cron.schedule('* * * * *', async () => {
      try {
        await processEmailQueue();
      } catch (error) {
        console.error('📧 [CRON] Error processing email queue:', error);
      }
    }, {
      timezone: 'America/Sao_Paulo'
    });

    // ============================================
    // NURTURING SEQUENCES SCHEDULER
    // ============================================

    // Schedule nurturing sequences - runs every 2 minutes
    cron.schedule('*/2 * * * *', async () => {
      try {
        await executeNurturing();
      } catch (error) {
        console.error('🔄 [CRON] Error executing nurturing sequences:', error);
      }
    }, {
      timezone: 'America/Sao_Paulo'
    });

    // Carteira: "Sem resposta" e negociações perdidas voltam para a fila - a cada hora
    cron.schedule('15 * * * *', async () => {
      try {
        await executeCarteiraReactivation();
      } catch (error) {
        console.error('[CRON] Error reactivating carteira:', error);
      }
    }, {
      timezone: 'America/Sao_Paulo'
    });

    // Schedule task reminders - runs every minute to check for due reminders
    cron.schedule('* * * * *', async () => {
      try {
        await executeTaskReminders();
      } catch (error) {
        console.error('⏰ [CRON] Error executing task reminders:', error);
      }
    }, {
      timezone: 'America/Sao_Paulo'
    });

    // Conexão com Facebook/Instagram perto de vencer: avisa donos e admins (todo dia, 9h)
    cron.schedule('0 9 * * *', async () => {
      try {
        await warnExpiringConnections();
      } catch (error) {
        console.error('📘 [CRON] Error warning expiring Meta connections:', error);
      }
    }, {
      timezone: 'America/Sao_Paulo'
    });

    // Social Mídia: avisos de prazo (posts com data chegando e ainda não aprovados)
    cron.schedule('*/15 * * * *', async () => {
      try {
        await runDueRules();
      } catch (error) {
        console.error('📅 [CRON] Error executing social due rules:', error);
      }
    }, {
      timezone: 'America/Sao_Paulo'
    });

    // Chat: guarda no nosso servidor os anexos que ainda estão em link temporário da UAZAPI
    cron.schedule('*/5 * * * *', async () => {
      try {
        await rescueUazapiMedia();
      } catch (error) {
        console.error('📅 [CRON] Error saving UAZAPI media:', error);
      }
    }, {
      timezone: 'America/Sao_Paulo'
    });

    // Social Mídia: publica no Instagram / Página o que chegou na hora
    cron.schedule('* * * * *', async () => {
      try {
        await runDuePublications();
      } catch (error) {
        console.error('📅 [CRON] Error publishing social posts:', error);
      }
    }, {
      timezone: 'America/Sao_Paulo'
    });

    // Secretary follow-up - checks every 30 minutes
    cron.schedule('*/30 * * * *', async () => {
      try {
        await executeSecretaryFollowups();
      } catch (error) {
        console.error('📌 [CRON] Error executing secretary follow-ups:', error);
      }
    }, {
      timezone: 'America/Sao_Paulo'
    });

    // Secretary daily digest - checks every minute (matches digest_hour and digest_minute config)
    cron.schedule('* * * * *', async () => {
      try {
        await executeSecretaryDigest();
      } catch (error) {
        console.error('📊 [CRON] Error executing secretary digest:', error);
      }
    }, {
      timezone: 'America/Sao_Paulo'
    });

    console.log('⏰ Notification scheduler started - checks every hour (timezone: America/Sao_Paulo)');
    console.log('📤 Campaign scheduler started - checks every 30 seconds');
    console.log('📅 Scheduled messages started - checks every minute');
    console.log('🌙 Asaas auto-sync started - runs at 2:00 AM daily');
    console.log('☀️ Asaas status check started - runs at 8:00 AM daily');
    console.log('🤖 CRM automation started - checks every 2 minutes');
    console.log('📧 Email queue processor started - checks every minute');
    console.log('🔄 Nurturing sequences started - checks every 2 minutes');
    console.log('⏰ Task reminders started - checks every minute');
    console.log('📌 Secretary follow-up started - checks every 30 minutes');
    console.log('📊 Secretary daily digest started - checks every hour');

    // AI Agent inactivity timeout - checks every minute
    cron.schedule('* * * * *', async () => {
      try {
        await checkInactivityTimeouts();
      } catch (error) {
        console.error('🤖 AI inactivity check error:', error.message);
      }
    });
    console.log('🤖 AI agent inactivity checker started - checks every minute');

    // Promoter score calculation - runs every 6 hours
    cron.schedule('0 */6 * * *', async () => {
      try {
        await executeScoreCalculation();
      } catch (error) {
        console.error('⭐ [CRON] Error calculating promoter scores:', error);
      }
    }, {
      timezone: 'America/Sao_Paulo'
    });
    console.log('⭐ Promoter score calculator started - runs every 6 hours');

    // Forgotten-punch scan runs hourly; alerts are deduplicated in the database.
    cron.schedule('0 * * * *', async () => {
      try {
        const orgs = await dbQuery('SELECT id FROM organizations');
        for (const org of orgs.rows) await scanForgottenPunches({ organizationId: org.id });
      } catch (error) { console.error('⏱️ [CRON] Error scanning forgotten punches:', error); }
    }, { timezone: 'America/Sao_Paulo' });
    console.log('⏱️ Forgotten-punch scanner started - runs hourly');

    // SmartRoute IA - otimização noturna 20h America/Sao_Paulo para D+1
    cron.schedule('0 20 * * *', async () => {
      try { await runNightlyOptimizer(); }
      catch (error) { console.error('🌙 [CRON] Erro na otimização noturna SmartRoute:', error); }
    }, { timezone: 'America/Sao_Paulo' });
    console.log('🌙 SmartRoute IA nightly optimizer started - runs at 20:00 (America/Sao_Paulo)');

    // SmartRoute - avisos do WhatsApp que ficaram na fila (o envio normal sai na hora)
    cron.schedule('* * * * *', () => { ensureSmartRouteTables().then(() => sendWhatsapp()).catch((e) => console.error('[CRON] Avisos SmartRoute:', e?.message || e)); });

    // SmartRoute IA - catch-up no startup (cobre downtime durante o horário do cron)
    setTimeout(() => {
      runCatchupOptimizer().catch((e) => console.error('🔁 [CATCHUP] Erro:', e?.message || e));
    }, 15000);


    // Wait reply timeout checker - checks every minute
    cron.schedule('* * * * *', async () => {
      try {
        await executeWaitReplyTimeouts();
      } catch (error) {
        console.error('⏳ [CRON] Error checking wait_reply timeouts:', error);
      }
    });
    console.log('⏳ Wait reply timeout checker started - checks every minute');

    // Supervisor IA Daily Audit - runs at 19:00
    cron.schedule('0 19 * * *', async () => {
      try {
        const { executeDailyAudit } = await import('./supervisor-audit-scheduler.js');
        await executeDailyAudit();
      } catch (error) {
        console.error('🛡️ [CRON] Error executing supervisor daily audit:', error);
      }
    }, {
      timezone: 'America/Sao_Paulo'
    });
    console.log('🛡️ Supervisor IA daily audit scheduled - runs at 19:00 daily');
  })();
}).catch((error) => {
  databaseInitError = error?.message || 'Database initialization failed';
  console.error('🛑 Database initialization crashed. API remains online in degraded mode:', error);
});
