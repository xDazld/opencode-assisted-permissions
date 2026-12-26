import { Rpc } from "@opencode/plugin/rpc"
import { PERMISSION_MODES } from "./config.js"

const modeSchema = {
  type: "string",
  enum: [...PERMISSION_MODES],
} as const

export const AssistedPermissionsApi = Rpc.define({
  id: "assisted-permissions",
  methods: {
    status: {
      input: {
        type: "object",
        properties: {
          sessionID: { type: "string" },
        },
        additionalProperties: false,
      },
      output: {
        type: "object",
        properties: {
          mode: modeSchema,
          defaultMode: modeSchema,
          reviewed: { type: "number" },
          approved: { type: "number" },
          declined: { type: "number" },
          failed: { type: "number" },
        },
        required: ["mode", "defaultMode", "reviewed", "approved", "declined", "failed"],
        additionalProperties: false,
      },
    },
    setMode: {
      input: {
        type: "object",
        properties: {
          sessionID: { type: "string" },
          mode: modeSchema,
        },
        required: ["mode"],
        additionalProperties: false,
      },
      output: {
        type: "object",
        properties: {
          mode: modeSchema,
          defaultMode: modeSchema,
        },
        required: ["mode", "defaultMode"],
        additionalProperties: false,
      },
    },
  },
  events: {},
})
