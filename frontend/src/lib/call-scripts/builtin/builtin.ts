import { openaiScripts } from "./openai";
import { anthropicScripts } from "./anthropic";
import { geminiScripts } from "./gemini";
import { agnesScripts } from "./agnes";
import { seedanceScripts } from "./seedance";
import { wanScripts } from "./wan";
import { klingScripts } from "./kling";
import { viduScripts } from "./vidu";
import { hailuoScripts } from "./hailuo";
import { xaiScripts } from "./xai";
import { grok2apiScripts } from "./grok2api";
import type { CallScript } from "../types";

// 新增内置脚本只需新增一个定义文件，并在此注册；OpenAI 始终优先。
export const builtinCallScripts: CallScript[] = [
    ...openaiScripts,
    ...anthropicScripts,
    ...geminiScripts,
    ...agnesScripts,
    ...seedanceScripts,
    ...wanScripts,
    ...klingScripts,
    ...viduScripts,
    ...hailuoScripts,
    ...xaiScripts,
    ...grok2apiScripts,
];
