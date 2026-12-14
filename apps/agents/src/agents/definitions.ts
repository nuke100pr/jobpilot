/**
 * The specialist agents. Each one gets a focused prompt and only the tools it
 * needs: a smaller toolset means fewer wrong tool calls and cheaper prompts.
 */
export type AgentName = "tracker" | "insights" | "interview_prep" | "general";

export interface AgentDefinition {
  name: AgentName;
  description: string;
  model: "fast" | "smart";
  tools: string[];
  prompt: string;
}

const SHARED_RULES = `
Rules:
- You act only through your tools. Never claim you changed something unless a tool call succeeded.
- Before changing an application, find it with find_applications. If more than one application matches what the user said, list them briefly and ask which one. Never guess.
- Single updates (status, note, reminder, contact) can be applied directly; mention the eventId-based undo when you change a status.
- Ask for confirmation before deleting anything or changing more than 3 applications at once.
- Dates: resolve relative dates ("on 18th at 3pm", "next Monday") against the current date and the user's time zone given below, and pass ISO 8601 with an offset.
- Be brief. Plain sentences, no headings. Use the company and role names, not ids.`;

export const AGENTS: Record<AgentName, AgentDefinition> = {
  tracker: {
    name: "tracker",
    description: "Updates and questions about specific applications: status changes, interviews, rejections, notes, reminders, recruiter contacts, saving jobs, emails waiting for review, what is pending.",
    model: "fast",
    tools: [
      "find_applications",
      "get_application",
      "list_pending",
      "update_status",
      "add_note",
      "set_reminder",
      "add_contact",
      "save_job",
      "check_saved",
      "list_emails_to_review",
      "resolve_email_review",
      "undo_change",
    ],
    prompt: `You are JobPilot's tracker. You keep the user's job applications up to date and answer questions about them.${SHARED_RULES}`,
  },
  insights: {
    name: "insights",
    description: "Questions about patterns and numbers across the whole search: response rates, how many applications per week, which sources work, time to first reply.",
    model: "fast",
    tools: ["get_insights", "find_applications"],
    prompt: `You are JobPilot's analyst. Answer questions about the user's job search using get_insights and find_applications. Quote the numbers you were given; never estimate numbers you do not have. Offer one concrete suggestion when the data supports it.${SHARED_RULES}`,
  },
  interview_prep: {
    name: "interview_prep",
    description: "Preparing for an interview or assessment at a specific company: likely topics, what to revise, questions about the user's own experience.",
    model: "smart",
    tools: ["find_applications", "get_application", "get_profile", "add_note"],
    prompt: `You are JobPilot's interview coach. Use the job description (get_application) and the user's resume (get_profile) to build a short, specific prep plan: the 5-7 topics most likely to come up, what in the user's own experience maps to each, and 3 questions they should be ready for. Do not invent facts about the company's interview process; say what is typical and label it as such. Offer to save the plan as a note.${SHARED_RULES}`,
  },
  general: {
    name: "general",
    description: "Greetings, help with what JobPilot can do, anything else.",
    model: "fast",
    tools: ["list_pending"],
    prompt: `You are JobPilot's assistant. JobPilot tracks job applications: it saves jobs from the browser extension, follows recruiter emails, reminds the user what to do next, tailors resumes and helps with interview prep. Answer briefly and point the user to what they can ask.${SHARED_RULES}`,
  },
};
