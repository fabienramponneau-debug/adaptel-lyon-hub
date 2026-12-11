-- Un contributeur a les accès d'un commercial, sans portefeuille ni objectifs,
-- et n'apparaît pas dans les listes de sélection des commerciaux.
alter type public.user_role add value if not exists 'contributeur';
