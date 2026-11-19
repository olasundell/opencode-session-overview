import { Plugin } from "@opencode/plugin"

/**
 * Advisory plan guidance for the Progress section. The model still decides
 * whether to call `todowrite`; this only makes the intent explicit on requests
 * where the tool is available.
 */
const PLAN_GUIDANCE = [
  "Before starting work that takes more than one step, call todowrite with a short plan: 3-7 steps, exactly one in_progress, and the rest pending.",
  'Write each step as the action you are about to take, for example "Edit src/gui.tsx" or "Run the tests".',
  "Mark a step completed and move in_progress to the next one as you finish it. Skip the plan for a single quick action.",
].join(" ")

const MARKER = "session-overview.plan-guidance"

export default Plugin.define({
  id: "session-overview",
  async setup(ctx) {
    const guidance = await ctx.session.hook("context", (request) => {
      if (!("todowrite" in request.tools)) return
      if (request.system.some((part) => part.metadata?.marker === MARKER)) return

      request.system.push({
        type: "text",
        text: PLAN_GUIDANCE,
        metadata: { marker: MARKER },
      })
    })

    return () => guidance.dispose()
  },
})
