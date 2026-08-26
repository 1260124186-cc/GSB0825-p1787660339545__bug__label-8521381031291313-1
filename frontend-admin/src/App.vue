<template>
  <div class="app-container">
    <SidePanel />
  </div>
</template>

<script setup lang="ts">
import SidePanel from '@/components/SidePanel/index.vue'
</script>

<style scoped lang="scss">
.app-container {
  width: 100%;
  min-height: 100vh;
  background: var(--bg-gradient);
}
</style>
