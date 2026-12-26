<script setup lang="ts">
import { useId } from 'vue'

defineProps<{ dark: boolean }>()
const id = useId()
</script>

<template>
  <svg viewBox="0 0 400 214" role="img" aria-label="A sailboat on a mountain lake" :class="{ night: dark }">
    <defs>
      <linearGradient :id="`${id}-sky`" x2="0" y2="1">
        <stop stop-color="var(--sky)" />
        <stop offset=".56" stop-color="var(--haze)" />
        <stop offset="1" stop-color="var(--horizon)" />
      </linearGradient>
      <linearGradient :id="`${id}-lake`" x2=".1" y2="1">
        <stop stop-color="var(--reflection)" />
        <stop offset="1" stop-color="var(--water)" />
      </linearGradient>
      <radialGradient :id="`${id}-glow`">
        <stop stop-color="#fff9d9" />
        <stop offset="1" stop-color="#ffddaf" stop-opacity="0" />
      </radialGradient>
      <path :id="`${id}-pine`" d="M0-60 -5-39 -2-41 -8-29 -4-31 -10-18 -6-20 -13-3 -1-5V1H1V-5L13-3 6-20 10-18 4-31 8-29 2-41 5-39Z" />
      <g :id="`${id}-trees`">
        <use :href="`#${id}-pine`" />
        <use :href="`#${id}-pine`" transform="translate(13 2) scale(.65 .8)" />
        <use :href="`#${id}-pine`" transform="translate(24 3) scale(.5)" />
        <use :href="`#${id}-pine`" transform="translate(34 6) scale(.68 .95)" />
      </g>
    </defs>
    <path :fill="`url(#${id}-sky)`" d="M0 0H400V137H0Z" />
    <g fill="#fff9df">
      <path d="M180 26l1 3 3 1-3 1-1 3-1-3-3-1 3-1ZM101 9l1 2 2 1-2 1-1 2-1-2-2-1 2-1ZM335 24l1 2 2 1-2 1-1 2-1-2-2-1 2-1Z" />
      <path stroke="#fff9df" stroke-linecap="round" stroke-width="1.7" d="M9 23h.1M64 9h.1M159 22h.1M205 11h.1M222 49h.1M283 14h.1M305 51h.1M384 35h.1M110 42h.1M149 47h.1M39 59h.1M362 9h.1M116 17h.1M298 79h.1" />
      <path v-if="dark" d="M243 55a24 24 0 0 0 20 43q-27-13-20-43" />
      <circle v-else cx="249" cy="78" r="24" />
    </g>
    <g fill="var(--cloud)" opacity=".77">
      <path d="M0 40Q18 39 24 32Q34 25 50 33Q63 14 81 26C91 33 98 24 109 35L150 39 86 39 63 42 0 43ZM5 53 74 47 135 48 157 51 73 51 45 55Z" />
      <path d="M293 56 323 52Q337 40 349 48Q359 37 376 42Q387 31 400 31V58ZM175 73 203 69 259 74 202 74ZM196 85 238 82 289 84 279 86Z" />
    </g>
    <path fill="var(--ridge)" d="M0 94 114 65 148 89 167 82 213 104 233 98 242 105 267 91 290 100 324 85 334 88 346 72 354 71 364 57 388 61 400 56V134H0Z" />
    <path fill="var(--mountain)" d="M0 82 36 56 49 66 61 69 71 65 86 68 108 55 117 52 130 38 139 48 163 65 170 68 190 91 198 94 215 108 263 127H0Z" />
    <path fill="var(--haze)" d="M83 72 108 55 117 52 130 38 139 48 163 65 170 68 190 91 175 86 163 76 152 74 157 82 140 68 135 54 121 67 125 53 115 60 101 62Z" />
    <path fill="var(--cloud)" d="M102 58 117 52 130 38 139 48 162 64 144 56 141 58 134 49 131 54 129 48 118 60 120 54Z" />
    <path fill="var(--shore)" opacity=".4" d="M0 61 15 70 19 67 43 79 55 82 76 92 83 100 103 94 137 111 156 118 168 117 201 130H0ZM400 85 383 94 367 96 360 105 353 102 336 103 305 115 275 127H400Z" />
    <path :fill="`url(#${id}-lake)`" d="M0 127H400V214H0Z" />
    <ellipse cx="249" cy="111" rx="129" ry="99" :fill="`url(#${id}-glow)`" :opacity="dark ? .24 : .88" />
    <g stroke="#fff7d5" stroke-linecap="round" stroke-width="1.4" opacity=".75">
      <path d="M182 128H321M210 132H268M224 135H287M207 141H252M255 141H271M238 146H256M209 151H249M259 150H291M234 159H268M216 166H248M241 171H284M222 185H277M261 197H295" />
      <path opacity=".7" d="M74 142H143M131 149H189M100 158H157M317 140H361M295 150H326M130 181H200M343 172H384M176 198H225M50 176H104" />
    </g>
    <g fill="var(--shore)">
      <path d="M0 99Q42 109 58 117L165 137 84 142 0 139ZM400 106V138L308 135Q374 127 400 106" />
      <use :href="`#${id}-trees`" transform="translate(0 120)" />
      <use :href="`#${id}-trees`" transform="translate(45 126) scale(.7)" />
      <use :href="`#${id}-trees`" transform="translate(80 131) scale(.4)" />
      <use :href="`#${id}-trees`" transform="translate(400 129) scale(-.9 1)" />
      <path d="M267 50q4-2 8 2 2-5 7-5M287 42q2-1 5 2 1-4 5-4M303 57q2-2 4 1 1-3 4-4" fill="none" stroke="var(--shore)" stroke-width="1.4" stroke-linecap="round" />
    </g>
    <g transform="translate(194 156)">
      <path d="M-17-1 20-2 13 4H-11Z" fill="#353357" />
      <path d="M0-2V-43" stroke="#554569" stroke-width="1.3" />
      <path fill="#fff5dc" d="M-2-40-3-5H-17Q-5-23-2-40ZM2-35 17-6H2Z" />
      <path fill="#ff8177" d="M2-42 14-39 2-37Z" />
      <path fill="#ffe4ce" opacity=".54" d="M-16 8H14L8 11H-12ZM-8 13H10L5 15H1L7 19H-5L-1 24H-6Z" />
    </g>
    <g fill="var(--forest)">
      <path d="M0 153L28 162 47 178 75 185 82 194 107 194 113 202 159 214H0ZM400 166 382 171 368 184 352 184 334 196 318 202 282 214H400Z" />
      <use :href="`#${id}-pine`" transform="translate(12 183) scale(1.7)" />
      <use :href="`#${id}-pine`" transform="translate(37 194) scale(1.1)" />
      <use :href="`#${id}-pine`" transform="translate(396 194) scale(1.36)" />
      <use :href="`#${id}-pine`" transform="translate(371 202) scale(.8)" />
    </g>
  </svg>
</template>

<style scoped>
svg {
  --sky: #888edc;
  --haze: #f8a1a6;
  --horizon: #ffdaa0;
  --cloud: #ffdec7;
  --ridge: #a275a4;
  --mountain: #71679e;
  --shore: #383e77;
  --reflection: #f1b0b5;
  --water: #535eab;
  --forest: #1a2651;
}
.night {
  --sky: #191a55;
  --haze: #7162ab;
  --horizon: #cf7c9a;
  --cloud: #9891ca;
  --ridge: #6d5798;
  --mountain: #39366e;
  --shore: #242753;
  --reflection: #9482bd;
  --water: #272c76;
  --forest: #111533;
}
</style>
