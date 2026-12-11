/**
 * When the data pipeline starts each day. Both the Methodology page and the
 * MCP page read this, so the stated time has one home. A scheduled job starts
 * the run (data-pipeline.yml has no cron of its own); the time is 5:00 a.m.
 * in Toronto, so its UTC equivalent moves with daylight saving.
 * Pinned by config/__tests__/pipelineSchedule.test.ts.
 */
export const PIPELINE_START_LOCAL = '5:00 a.m. Eastern time'

export const PIPELINE_START_UTC = '10:00 UTC in winter, 09:00 UTC in summer'

export const PIPELINE_START_TEXT = `${PIPELINE_START_LOCAL} (${PIPELINE_START_UTC})`
