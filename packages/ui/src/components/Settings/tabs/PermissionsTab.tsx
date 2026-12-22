import React from 'react';
import { PermissionManager } from '../../PermissionManager';
import { ClassifierActivity } from '../../ClassifierActivity';
import { AuditActivity } from '../../AuditActivity';

export function PermissionsTab({ onPermissionModeSaved }: {
  onPermissionModeSaved?: (mode: 'manual' | 'auto' | 'bypass') => void;
}) {
  return (
    <div className="w-full space-y-8">
      <PermissionManager onModeSaved={onPermissionModeSaved} />
      <ClassifierActivity />
      <AuditActivity />
    </div>
  );
}
