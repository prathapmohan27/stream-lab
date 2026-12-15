import { Component } from '@angular/core';
import { Routes } from '@angular/router';

/**
 * Renders nothing. The pages live in App and stay alive when you leave them,
 * so a running eval or tool loop keeps its results: the routes only decide
 * which page is shown (see App.page).
 */
@Component({ selector: 'lab-route', template: '' })
class RouteMarker {}

/** One entry per page, in nav order. `path` is the URL, `title` the tab title. */
export const PAGES = [
  { path: 'streaming', label: 'Streaming', title: 'Streaming · Stream Lab' },
  { path: 'evals', label: 'Eval dataset', title: 'Eval dataset · Stream Lab' },
  { path: 'prompts', label: 'Prompt engineering', title: 'Prompt engineering · Stream Lab' },
  { path: 'tools', label: 'Tool use', title: 'Tool use · Stream Lab' },
  { path: 'rag', label: 'RAG', title: 'RAG · Stream Lab' },
  { path: 'features', label: 'Claude features', title: 'Claude features · Stream Lab' },
] as const;

export type PagePath = (typeof PAGES)[number]['path'];

export const routes: Routes = [
  ...PAGES.map(({ path, title }) => ({ path, title, component: RouteMarker })),
  { path: '', pathMatch: 'full', redirectTo: 'streaming' },
  { path: '**', redirectTo: 'streaming' },
];
