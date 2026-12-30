/**
 * AgentScheduler - Планировщик задач
 * Модуль для работы с планировщиком задач
 */

import { HTTPClient } from '../client/http-client';

export interface ScheduledTask {
  id: string;
  name: string;
  description?: string;
  task_type: 'http_request' | 'webhook' | 'script' | 'data_sync';
  schedule: string; // Cron expression
  payload: any;
  is_active: boolean;
  created_at: string;
  updated_at: string;
  last_run?: string;
  next_run?: string;
  created_by: number;
  // Rules Engine integration - event generation
  event_trigger_key?: string;  // Unique key for triggering rules
  event_type?: string;  // Type of event to emit (e.g., "scheduler_task_completed")
  event_data_template?: Record<string, any>;  // Template for event data
}

export interface TaskExecution {
  id: string;
  task_id: string;
  status: 'running' | 'completed' | 'failed' | 'cancelled';
  started_at: string;
  completed_at?: string;
  duration?: number;
  result?: any;
  error_message?: string;
  logs: string[];
}

export interface TaskStats {
  total_tasks: number;
  active_tasks: number;
  total_executions: number;
  successful_executions: number;
  failed_executions: number;
  success_rate: number;
  average_execution_time: number;
  executions_by_hour: Array<{
    hour: string;
    count: number;
  }>;
}

export class AgentScheduler {
  private client: HTTPClient;

  constructor(client: HTTPClient) {
    this.client = client;
  }

  /**
   * Создание задачи
   */
  async createTask(task: {
    name: string;
    description?: string;
    task_type: 'http_request' | 'webhook' | 'script' | 'data_sync';
    schedule: string; // Cron expression
    payload: any;
    is_active?: boolean;
    // Rules Engine integration - event generation
    event_trigger_key?: string;  // Unique key for triggering rules
    event_type?: string;  // Type of event to emit (e.g., "scheduler_task_completed")
    event_data_template?: Record<string, any>;  // Template for event data
  }): Promise<ScheduledTask> {
    const response = await this.client.post('/scheduler/tasks', task);
    return response.data;
  }

  /**
   * Получение списка задач
   */
  async getTasks(params?: {
    is_active?: boolean;
    task_type?: string;
    limit?: number;
    offset?: number;
    project_id?: number;
  }): Promise<{
    tasks: ScheduledTask[];
    total: number;
    has_more: boolean;
  }> {
    const response = await this.client.get('/scheduler/tasks', params);
    return response.data;
  }

  /**
   * Получение задачи по ID
   */
  async getTask(taskId: string, projectId?: number): Promise<ScheduledTask> {
    const project_id = projectId ?? this.client.getConfig().projectId;
    const response = await this.client.get(`/scheduler/tasks/${taskId}`, {
      project_id,
    });
    return response.data;
  }

  /**
   * Обновление задачи
   */
  async updateTask(taskId: string, updates: {
    name?: string;
    description?: string;
    schedule?: string;
    payload?: any;
    enabled?: boolean;
    /** @deprecated use `enabled` */
    is_active?: boolean;
  }, projectId?: number): Promise<ScheduledTask> {
    const project_id = projectId || this.client.getConfig().projectId;
    const response = await this.client.put(`/scheduler/tasks/${taskId}`, updates, { params: { project_id } });
    return response.data;
  }

  /**
   * Удаление задачи
   */
  async deleteTask(taskId: string, projectId?: number): Promise<{
    success: boolean;
    message: string;
  }> {
    const project_id = projectId || this.client.getConfig().projectId;
    const response = await this.client.delete(`/scheduler/tasks/${taskId}`, { params: { project_id } });
    return response.data;
  }

  /**
   * Активация задачи
   */
  async activateTask(taskId: string, projectId?: number): Promise<ScheduledTask> {
    return await this.updateTask(taskId, { enabled: true }, projectId);
  }

  /**
   * Деактивация задачи
   */
  async deactivateTask(taskId: string, projectId?: number): Promise<ScheduledTask> {
    return await this.updateTask(taskId, { enabled: false }, projectId);
  }

  /**
   * Немедленное выполнение задачи
   */
  async executeTask(taskId: string, projectId?: number): Promise<{
    execution_id: string;
    status: 'started' | 'queued';
    message: string;
  }> {
    const project_id = projectId || this.client.getConfig().projectId;
    const response = await this.client.post(`/scheduler/tasks/${taskId}/execute`, {}, {
      params: { project_id },
      idempotencyKey: `scheduler-execute-${project_id || 'none'}-${taskId}`,
    });
    return response.data;
  }

  /**
   * Execution receipts (execution_ecosystem_logs), not leaf task.executions[].
   */
  async getTaskExecutions(
    taskId: string,
    params?: { project_id?: number; limit?: number; offset?: number },
  ): Promise<{
    executions: TaskExecution[];
    total: number;
    has_more: boolean;
  }> {
    const project_id = params?.project_id ?? this.client.getConfig().projectId;
    const response = await this.client.get(`/scheduler/tasks/${taskId}/executions`, {
      project_id,
      limit: params?.limit,
      offset: params?.offset,
    });
    return response.data;
  }
}



