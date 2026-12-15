import { Effect, Schema } from "effect"
import * as Tool from "./tool"
import { Question } from "../question"
import DESCRIPTION from "./question.txt"
import { Unattended } from "@/session/unattended"

export const Parameters = Schema.Struct({
  questions: Schema.mutable(Schema.Array(Question.Prompt)).annotate({ description: "Questions to ask" }),
})

type Metadata = {
  answers: ReadonlyArray<Question.Answer>
}

export const QuestionTool = Tool.define<typeof Parameters, Metadata, Question.Service>(
  "question",
  Effect.gen(function* () {
    const question = yield* Question.Service

    return {
      description: DESCRIPTION,
      parameters: Parameters,
      execute: (params: Schema.Schema.Type<typeof Parameters>, ctx: Tool.Context<Metadata>) =>
        Effect.gen(function* () {
          // A loop runs while nobody is there, and a question has no timeout: waiting
          // for an answer would end the run without saying so. `off` means a person is
          // watching the session and wants to be asked.
          const policy = Unattended.policyOf(ctx.sessionID)
          if (policy && policy.mode !== "off")
            return {
              title: "Nobody is there to answer",
              output: [
                "This session runs unattended, so nobody will answer. Do not ask again and do not stop.",
                "Choose the option you would recommend, prefer one that is easy to undo, write the choice and",
                "the reason where the work is recorded, and continue.",
              ].join(" "),
              metadata: { answers: [] as ReadonlyArray<Question.Answer> },
            }

          const answers = yield* question.ask({
            sessionID: ctx.sessionID,
            questions: params.questions,
            tool: ctx.callID ? { messageID: ctx.messageID, callID: ctx.callID } : undefined,
          })

          const formatted = params.questions
            .map((q, i) => `"${q.question}"="${answers[i]?.length ? answers[i].join(", ") : "Unanswered"}"`)
            .join(", ")

          return {
            title: `Asked ${params.questions.length} question${params.questions.length > 1 ? "s" : ""}`,
            output: `User has answered your questions: ${formatted}. You can now continue with the user's answers in mind.`,
            metadata: {
              answers,
            },
          }
        }).pipe(Effect.orDie),
    }
  }),
)
