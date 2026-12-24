**Tune compaction once for every agent preset.** This page owns the full `compaction-basic` policy — threshold, headroom, the retention tail and quoting, summarization target, summary caps and omissions, tool-result limits, failure thresholds, per-model policies, and the automatic switch — and applies it in memory to every mounted policy. The tune is stored in this bundle's row only, so preset patches stay untouched and uninstalling restores each preset's own values.

[Full documentation](https://github.com/jinluchang/deepseek-harness-plugins/tree/main/dsh-compaction-tuner)
