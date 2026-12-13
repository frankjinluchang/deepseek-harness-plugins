**Tune model-call retry and timeout policy in one place.** Set the retry preset and the two process-wide HTTP fetch timeouts, then override the retry policy and timeouts of a provider route that deviates. Global retry values reach a route only when you apply them, and a route override is written only when you save it.

[Full documentation](https://github.com/jinluchang/deepseek-harness-plugins/tree/main/dsh-llm-api-call-tuning)
