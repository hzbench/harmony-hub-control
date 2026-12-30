'use strict';
// The interface is at /go/. This page only sends old addresses (bookmarks, installed apps) there.
// Pairing happens at /go/ too, at whatever address was asked for.
{
  const moved = {'#devices':'#/manage', '#activities':'#/manage-activities', '#settings':'#/settings'};
  const hash = location.hash;
  location.replace('/go/'+(hash.startsWith('#/') ? hash : moved[hash]||''));
}
