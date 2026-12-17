import React from 'react';
import { PermissionManager } from '../../PermissionManager';
import { ClassifierActivity } from '../../ClassifierActivity';

export function PermissionsTab() {
  return (
    <div className="w-full space-y-8">
      <PermissionManager />
      <ClassifierActivity />
    </div>
  );
}
