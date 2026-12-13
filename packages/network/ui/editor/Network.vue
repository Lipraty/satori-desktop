<script setup lang="ts">
import AdapterList from './AdapterList.vue'
</script>

<template>
  <section class="fluent-panel" aria-labelledby="network-title">
    <header class="fluent-panel-header">
      <h2 id="network-title" class="fluent-panel-title">Network</h2>
    </header>
    <div class="fluent-panel-body network-body">
      <AdapterList />
    </div>
  </section>
</template>

<style scoped>
.network-body { flex: 1; padding: 12px; overflow: hidden; }
</style>
