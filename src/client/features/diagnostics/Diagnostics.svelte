<script lang="ts">
  import type { RuntimeSnapshot } from '../../../shared/protocol';
  let { snapshot }: { snapshot: RuntimeSnapshot } = $props();
</script>
<section class="panel" aria-label="主机诊断">
  <h2>主机诊断</h2>
  {#if snapshot.report}
    <dl><div><dt>平台</dt><dd>{snapshot.report.platform}</dd></div>
    <div><dt>时钟服务启动时间</dt><dd>{new Date(snapshot.report.startedAt).toLocaleString('zh-CN', { hour12: false })}</dd></div></dl>
  {/if}
</section>
