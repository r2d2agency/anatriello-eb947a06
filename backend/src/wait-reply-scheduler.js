// Flow resume scheduler
// Runs every minute and continues flow sessions that are waiting in the database:
//  - wait_reply nodes whose deadline passed without an answer (follows the "timeout" path)
//  - long delay nodes whose time has come (resume_at)
// Everything lives in flow_sessions, so a server restart loses nothing: the next run
// picks up whatever came due while the server was down.
import { query } from './db.js';

const BATCH_SIZE = 50;
let running = false;

async function loadExecutor() {
  return await import('./lib/flow-executor.js');
}

function parseVariables(session) {
  return typeof session.variables === 'string'
    ? JSON.parse(session.variables || '{}')
    : (session.variables || {});
}

async function endSession(conversationId) {
  await query(
    `UPDATE flow_sessions SET is_active = false, ended_at = NOW() WHERE conversation_id = $1 AND is_active = true`,
    [conversationId]
  );
}

/**
 * Last check before the "no reply" path: did the contact send anything since the
 * wait started? Covers a reply that reached the chat but never reached the flow.
 */
async function findReplySinceWait(session, replyTypes) {
  const result = await query(
    `SELECT m.content, m.message_type
     FROM chat_messages m
     WHERE m.conversation_id = $1 AND m.from_me = false
       AND m.message_type = ANY($3::text[])
       AND m.timestamp > (
         SELECT MAX(e.created_at) FROM flow_session_events e
         WHERE e.conversation_id = $1 AND e.node_id = $2 AND e.type = 'waiting_input'
           AND e.created_at >= $4::timestamptz
       )
     ORDER BY m.timestamp ASC
     LIMIT 1`,
    [session.conversation_id, session.current_node_id, replyTypes, session.started_at]
  );
  return result.rows[0] || null;
}

/**
 * Resume a flow from the timeout handle of a wait_reply node
 */
async function resumeFlowTimeout(session) {
  const { flow_id: flowId, conversation_id: conversationId, current_node_id: currentNodeId } = session;
  const { continueFlowAfterTimeout, continueFlowWithInput, addExecutionLog, FLOW_REPLY_TYPES } = await loadExecutor();
  try {
    const reply = await findReplySinceWait(session, FLOW_REPLY_TYPES).catch((err) => {
      console.error('[WaitReply] Could not check for replies:', err.message);
      return null;
    });
    if (reply) {
      const isText = reply.message_type === 'text';
      const result = await continueFlowWithInput(
        conversationId,
        isText && reply.content ? reply.content : '[Anexo]',
        { claimed: true }
      );
      console.log(`[WaitReply] Contact had replied (${reply.message_type}) in conversation ${conversationId}:`, result?.success ? 'success' : result?.error);
      return;
    }

    const variables = parseVariables(session);
    console.log(`[WaitReply] Timeout triggered for conversation ${conversationId}, current node ${currentNodeId}, flow ${flowId}`);

    const edgesResult = await query(
      'SELECT * FROM flow_edges WHERE flow_id = $1 AND source_node_id = $2',
      [flowId, currentNodeId]
    );
    const timeoutEdge = edgesResult.rows.find(e => e.source_handle === 'timeout') || null;

    if (!timeoutEdge) {
      addExecutionLog(conversationId, {
        type: 'timeout', flowId, nodeId: currentNodeId, nodeType: 'wait_reply',
        message: 'Sem resposta no prazo; o nó não tem caminho de "não respondeu", fluxo encerrado',
      });
      await endSession(conversationId);
      return;
    }

    const nextNodeId = timeoutEdge.target_node_id;
    addExecutionLog(conversationId, {
      type: 'timeout', flowId, nodeId: currentNodeId, nodeType: 'wait_reply',
      message: 'Sem resposta no prazo; seguindo pelo caminho "não respondeu"',
    });

    await query(
      `UPDATE flow_sessions
       SET variables = $1, current_node_id = $2, updated_at = NOW()
       WHERE conversation_id = $3 AND is_active = true`,
      [JSON.stringify(variables), nextNodeId, conversationId]
    );

    const result = await continueFlowAfterTimeout(conversationId, flowId, nextNodeId, variables);
    console.log(`[WaitReply] Flow continued after timeout:`, result?.success ? 'success' : result?.error || 'unknown error');
  } catch (error) {
    console.error(`[WaitReply] Error handling timeout for conversation ${conversationId}:`, error);
    addExecutionLog(conversationId, { type: 'error', flowId, nodeId: currentNodeId, message: `Erro ao seguir após o prazo: ${error.message}` });
  }
}

/**
 * Resume a flow whose long delay has finished
 */
async function resumeAfterDelay(session) {
  const { flow_id: flowId, conversation_id: conversationId, current_node_id: currentNodeId } = session;
  const { continueFlowAfterTimeout, addExecutionLog } = await loadExecutor();
  try {
    addExecutionLog(conversationId, { type: 'resumed', flowId, nodeId: currentNodeId, message: 'Atraso concluído; fluxo retomado' });
    const result = await continueFlowAfterTimeout(conversationId, flowId, currentNodeId, parseVariables(session));
    console.log(`[FlowDelay] Flow resumed for conversation ${conversationId}:`, result?.success ? 'success' : result?.error || 'unknown error');
  } catch (error) {
    console.error(`[FlowDelay] Error resuming conversation ${conversationId}:`, error);
    addExecutionLog(conversationId, { type: 'error', flowId, nodeId: currentNodeId, message: `Erro ao retomar após o atraso: ${error.message}` });
  }
}

/**
 * Claim the due sessions in one statement, so two runs never pick the same one.
 */
async function claimDue(column, extraSet) {
  const result = await query(
    `UPDATE flow_sessions fs
     SET ${column} = NULL${extraSet}, updated_at = NOW()
     WHERE fs.id IN (
       SELECT id FROM flow_sessions
       WHERE is_active = true AND ${column} IS NOT NULL AND ${column} <= NOW()
       ORDER BY ${column}
       LIMIT ${BATCH_SIZE}
       FOR UPDATE SKIP LOCKED
     )
     RETURNING fs.*`
  );
  return result.rows;
}

/**
 * Check for expired wait_reply sessions and due delays, and continue them
 */
export async function executeWaitReplyTimeouts() {
  if (running) return;
  running = true;
  try {
    const timedOut = await claimDue('wait_reply_expires_at', ', wait_reply_variable = NULL');
    if (timedOut.length) console.log(`[WaitReply] Found ${timedOut.length} expired wait_reply sessions`);
    for (const session of timedOut) {
      await resumeFlowTimeout(session);
      await new Promise(r => setTimeout(r, 300));
    }

    const due = await claimDue('resume_at', '');
    if (due.length) console.log(`[FlowDelay] Resuming ${due.length} flow sessions after delay`);
    for (const session of due) {
      await resumeAfterDelay(session);
      await new Promise(r => setTimeout(r, 300));
    }

    // Keep the flow log from growing forever
    if (new Date().getMinutes() === 0) {
      await query(`DELETE FROM flow_session_events WHERE created_at < NOW() - INTERVAL '60 days'`);
    }
  } catch (error) {
    console.error('[WaitReply] Scheduler error:', error);
  } finally {
    running = false;
  }
}
