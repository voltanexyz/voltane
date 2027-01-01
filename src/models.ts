// Prices in micro-USD per 1M tokens. `list` = issue price, `floor` = buyback price (80%).
export interface Model {
  id: string; name: string; maker: string; list: number; floor: number
  /** model id at Vikey */ upstream: string
  /** Vikey cost, IDR per 1M tokens (recheck at vikey.ai/pricing) */ costIn: number; costOut: number
}
const m = (id: string, name: string, maker: string, list: number, upstream: string, costIn: number, costOut: number): Model =>
  ({ id, name, maker, list, floor: Math.round(list * 0.8), upstream, costIn, costOut })

export const MODELS: Model[] = [
  m('deepseek-v4.1-flash', 'DeepSeek V4.1 Flash', 'DeepSeek', 600_000, 'deepseek/deepseek-v4.1-flash', 1350, 5400),
  m('glm-5.3-flash', 'GLM-5.3 Flash', 'Z.ai', 500_000, 'glm/glm-5.3-flash', 1350, 4500),
  m('qwen4-35b', 'Qwen4 35B', 'Qwen', 650_000, 'qwen/qwen4-35b-a3b', 1080, 5400),
]
export const modelById = (id: unknown) => MODELS.find((x) => x.id === id)
