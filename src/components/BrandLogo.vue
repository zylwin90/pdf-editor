<script setup lang="ts">
import logoUrl from '../assets/logo.png';

withDefaults(
  defineProps<{
    size?: number;
  }>(),
  {
    size: 28,
  },
);
</script>

<template>
  <img
    class="brand-logo"
    :src="logoUrl"
    :width="size"
    :height="size"
    alt=""
    aria-hidden="true"
    draggable="false"
  />
</template>
