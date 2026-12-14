-- Budget Agence (objectif CA et marge de toute l'agence), saisi depuis l'App agence.
-- Lecture seule pour les administrateurs actifs du CRM : vue « Agence » du pilotage.
grant select on public.objectifs_financiers_agence to authenticated;

drop policy if exists "Agency objective visible to admins" on public.objectifs_financiers_agence;
create policy "Agency objective visible to admins"
  on public.objectifs_financiers_agence
  for select
  to authenticated
  using (exists (
    select 1 from public.profiles administrator
    where administrator.id = (select auth.uid())
      and administrator.role = 'admin'::public.user_role
      and administrator.actif = true
  ));
