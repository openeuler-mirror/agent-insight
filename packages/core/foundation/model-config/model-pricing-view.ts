import defaultModels from './default-models.json';
import type { ModelPrice, ModelPricing } from './model-configuration-service';

const builtin: ModelPrice[] = Object.entries(defaultModels).flatMap(([key, value]) =>
  typeof value === 'string' ? [] : [{
    key,
    inputTokenPrice: value.inputTokenPrice,
    outputTokenPrice: value.outputTokenPrice,
    cacheReadInputTokenPrice: 'cacheReadInputTokenPrice' in value ? value.cacheReadInputTokenPrice : null,
    cacheCreationInputTokenPrice: 'cacheCreationInputTokenPrice' in value ? value.cacheCreationInputTokenPrice : null,
    contextWindow: value.contextWindow,
  }],
);

export function modelPricingView(isAdmin: boolean, custom: ModelPrice[], models: readonly string[]): ModelPricing {
  const customPrefixes = custom.map(price => price.key.toLowerCase());
  const defaultPrefixes = builtin.map(price => price.key.toLowerCase());
  return {
    currency: 'USD',
    isAdmin,
    builtin: builtin.map(price => ({ ...price })),
    custom,
    observed: [...new Set(models)].map(model => {
      const name = model.toLowerCase();
      const source = customPrefixes.some(prefix => name.startsWith(prefix)) ? 'custom'
        : defaultPrefixes.some(prefix => name.startsWith(prefix)) ? 'default' : null;
      return { model, hasPricing: source !== null, source };
    }),
  };
}
